import {
  MESSAGE_RESOURCE_KIND_PARAM,
  MESSAGE_RESOURCE_PATH,
  MESSAGE_RESOURCE_URL_PARAM,
  type MessageResourceKind,
} from "@mailbridge/contracts";

import { resolveServerUrl } from "../rpc/connection";

/** A font a message declares, with what the browser needs to use it for the right text. */
export interface FontSpec {
  readonly family: string;
  readonly url: string;
  readonly weight: string;
  readonly style: string;
  readonly stretch: string;
  readonly unicodeRange: string;
}

/** A font ready to hand to a frame: its declaration and its bytes. */
export interface ReadyFont {
  readonly spec: FontSpec;
  readonly bytes: ArrayBuffer;
}

interface Sheet {
  /** The sheet's rules without its fonts, which a frame is given as bytes instead. */
  readonly text: string;
  readonly fonts: ReadonlyArray<FontSpec>;
  readonly imports: ReadonlyArray<string>;
}

/** What a message needs from the web to be drawn finished, found once by parsing it. */
interface Plan {
  readonly sheets: ReadonlyArray<string>;
  readonly fonts: ReadonlyArray<FontSpec>;
}

const MAX_SHEET_CHARACTERS = 1_000_000;
const MAX_FONT_BYTES = 6 * 1024 * 1024;
const MAX_PLANS = 300;
const MAX_SHEETS_PER_MESSAGE = 6;
const MAX_FONTS_PER_MESSAGE = 12;
/** How long a message never prepared before waits for its style sheets and fonts. */
const RESOURCE_WAIT_MILLIS = 900;
const IMPORT = /@import\s+url\(\s*"([^"]+)"\s*\)\s*;?/gi;
const FONT_FACE = /@font-face\s*\{[^}]*\}/gi;
const FORMAT_PREFERENCE = ["woff2", "woff", "opentype", "truetype"];
/**
 * The local server's answer for an address that is not a style sheet or could not be fetched.
 * The frame would get nothing from it either, so it is kept as an empty sheet and the frame does
 * not wait for it.
 */
const NOTHING_THERE = 204;

/**
 * A least-recently-used store held under a total size: reading an entry makes it the newest, and
 * the oldest entries go once the total is over the limit.
 */
class SizedCache<Value> {
  private readonly entries = new Map<string, { readonly value: Value; readonly size: number }>();
  private total = 0;

  constructor(private readonly limit: number) {}

  get(key: string): Value | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Holds an entry, unless it is larger than the whole limit on its own. */
  set(key: string, value: Value, size: number) {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.total -= existing.size;
      this.entries.delete(key);
    }
    if (size > this.limit) return;
    this.entries.set(key, { value, size });
    this.total += size;
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.limit) break;
      this.entries.delete(oldest);
      this.total -= entry.size;
    }
  }
}

const sheets = new SizedCache<Sheet>(MAX_SHEET_CHARACTERS);
const fonts = new SizedCache<ArrayBuffer>(MAX_FONT_BYTES);
const plans = new SizedCache<Plan>(MAX_PLANS);
const fetching = new Map<string, Promise<void>>();
const preparing = new Map<string, Promise<void>>();

/** Names one body by its length and contents, so the same body is planned once. */
export function bodyFingerprint(html: string): string {
  let hash = 0;
  for (let index = 0; index < html.length; index += 1) {
    hash = (Math.imul(hash, 31) + html.charCodeAt(index)) | 0;
  }
  return `${html.length}|${hash}`;
}

function resourceAddress(url: string, kind: MessageResourceKind): string | null {
  return resolveServerUrl(MESSAGE_RESOURCE_PATH, {
    [MESSAGE_RESOURCE_URL_PARAM]: url,
    [MESSAGE_RESOURCE_KIND_PARAM]: kind,
  });
}

function unquoted(value: string): string {
  return value.trim().replace(/^(["'])(.*)\1$/, "$2");
}

/** The best address of a font's sources: the most compact format the browser reads. */
function bestSource(source: string): string | null {
  const candidates = [
    ...source.matchAll(/url\(\s*"?([^")]+)"?\s*\)(?:\s*format\(\s*"?([^")]+)"?\s*\))?/gi),
  ]
    .map((match) => ({ url: match[1] ?? "", format: (match[2] ?? "").toLowerCase() }))
    .filter((candidate) => /^https:\/\//i.test(candidate.url));
  for (const format of FORMAT_PREFERENCE) {
    const found = candidates.find((candidate) => candidate.format.startsWith(format));
    if (found !== undefined) return found.url;
  }
  return candidates[0]?.url ?? null;
}

/** Splits CSS into its rules without fonts, its fonts, and the sheets it imports. */
function readCss(css: string): Sheet {
  const imports = [...css.matchAll(IMPORT)].map((match) => match[1] ?? "").filter(Boolean);
  const parsed = new CSSStyleSheet();
  try {
    parsed.replaceSync(css.replace(IMPORT, ""));
  } catch {
    return { text: "", fonts: [], imports };
  }
  const rules: Array<string> = [];
  const declared: Array<FontSpec> = [];
  for (const rule of parsed.cssRules) {
    if (!(rule instanceof CSSFontFaceRule)) {
      rules.push(rule.cssText);
      continue;
    }
    const url = bestSource(rule.style.getPropertyValue("src"));
    if (url === null) continue;
    declared.push({
      family: unquoted(rule.style.getPropertyValue("font-family")),
      url,
      weight: rule.style.getPropertyValue("font-weight") || "normal",
      style: rule.style.getPropertyValue("font-style") || "normal",
      stretch: rule.style.getPropertyValue("font-stretch") || "normal",
      unicodeRange: rule.style.getPropertyValue("unicode-range") || "U+0-10FFFF",
    });
  }
  return { text: rules.join("\n"), fonts: declared, imports };
}

/** Everything a kept sheet holds, in characters: its rules, its imports and its fonts. */
function retainedSize(sheet: Sheet): number {
  const imports = sheet.imports.reduce((total, url) => total + url.length, 0);
  const declared = sheet.fonts.reduce(
    (total, spec) =>
      total +
      spec.family.length +
      spec.url.length +
      spec.weight.length +
      spec.style.length +
      spec.stretch.length +
      spec.unicodeRange.length,
    0,
  );
  return sheet.text.length + imports + declared + 1;
}

function answered(response: Response, type: string): boolean {
  return response.status === 200 && (response.headers.get("content-type") ?? "").startsWith(type);
}

function fetchSheet(url: string): Promise<void> {
  if (sheets.get(url) !== undefined) return Promise.resolve();
  const key = `style ${url}`;
  const inFlight = fetching.get(key);
  if (inFlight !== undefined) return inFlight;
  const address = resourceAddress(url, "style");
  if (address === null) return Promise.resolve();
  const done = fetch(address, { credentials: "omit", referrerPolicy: "no-referrer" })
    .then(async (response) => {
      if (response.status === NOTHING_THERE) return "";
      return answered(response, "text/css") ? response.text() : null;
    })
    .then((css) => {
      if (css === null) return;
      const sheet = readCss(css);
      sheets.set(url, sheet, retainedSize(sheet));
    })
    .catch(() => undefined)
    .finally(() => fetching.delete(key));
  fetching.set(key, done);
  return done;
}

function fetchFont(url: string): Promise<void> {
  if (fonts.get(url) !== undefined) return Promise.resolve();
  const key = `font ${url}`;
  const inFlight = fetching.get(key);
  if (inFlight !== undefined) return inFlight;
  const address = resourceAddress(url, "font");
  if (address === null) return Promise.resolve();
  const done = fetch(address, { credentials: "omit", referrerPolicy: "no-referrer" })
    .then((response) => (answered(response, "font/") ? response.arrayBuffer() : null))
    .then((bytes) => {
      if (bytes !== null && bytes.byteLength > 0) fonts.set(url, bytes, bytes.byteLength);
    })
    .catch(() => undefined)
    .finally(() => fetching.delete(key));
  fetching.set(key, done);
  return done;
}

/** A sheet and the sheets it imports, imports first, as they apply. */
function sheetWithImports(url: string): ReadonlyArray<Sheet> | null {
  const sheet = sheets.get(url);
  if (sheet === undefined) return null;
  const imported = sheet.imports.flatMap((address) => {
    const found = sheets.get(address);
    return found === undefined ? [] : [found];
  });
  return [...imported, sheet];
}

function parseRanges(unicodeRange: string): ReadonlyArray<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  for (const part of unicodeRange.split(",")) {
    const match = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
    if (match === null) continue;
    const start = match[1] ?? "0";
    if (start.includes("?")) {
      ranges.push([
        parseInt(start.replaceAll("?", "0"), 16),
        parseInt(start.replaceAll("?", "f"), 16),
      ]);
      continue;
    }
    ranges.push([parseInt(start, 16), parseInt(match[2] ?? start, 16)]);
  }
  return ranges;
}

/** The fonts a message's text uses: those whose characters appear in it, a few at most. */
function fontsForText(declared: ReadonlyArray<FontSpec>, text: string): ReadonlyArray<FontSpec> {
  const characters = new Set<number>();
  for (const character of text.slice(0, 20_000)) characters.add(character.codePointAt(0) ?? 0);
  const covers = (spec: FontSpec) =>
    parseRanges(spec.unicodeRange).some(([start, end]) => {
      for (const character of characters) {
        if (character >= start && character <= end) return true;
      }
      return false;
    });
  return declared.filter(covers).slice(0, MAX_FONTS_PER_MESSAGE);
}

function styleTexts(document: Document): ReadonlyArray<string> {
  return [...document.querySelectorAll("style")].map((element) => element.textContent ?? "");
}

/** The style sheets a parsed message links to and imports, in the order they apply. */
function linkedSheets(document: Document): ReadonlyArray<string> {
  const found: Array<string> = [];
  for (const css of styleTexts(document)) {
    for (const match of css.matchAll(IMPORT)) found.push(match[1] ?? "");
  }
  for (const link of document.querySelectorAll("link")) {
    const isSheet = (link.getAttribute("rel") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .includes("stylesheet");
    const href = link.getAttribute("href") ?? "";
    if (isSheet && /^https:\/\//i.test(href)) found.push(href);
  }
  return [...new Set(found.filter(Boolean))].slice(0, MAX_SHEETS_PER_MESSAGE);
}

function withinWait(work: Promise<unknown>): Promise<void> {
  const waited = new Promise<void>((resolve) => setTimeout(resolve, RESOURCE_WAIT_MILLIS));
  return Promise.race([work.then(() => undefined), waited]);
}

/**
 * Fetches, through the local server, the style sheets a parsed message links to and the fonts its
 * text uses, and keeps them, so the message's frame has them the moment it is written. Resolves
 * when they are kept, or after a short wait for a message that was never prepared.
 */
export function prepareResources(html: string, document: Document): Promise<void> {
  const fingerprint = bodyFingerprint(html);
  const inFlight = preparing.get(fingerprint);
  if (inFlight !== undefined) return inFlight;
  const work = (async () => {
    const linked = linkedSheets(document);
    await Promise.all(linked.map(fetchSheet));
    const imported = linked.flatMap((url) => sheets.get(url)?.imports ?? []);
    await Promise.all(imported.slice(0, MAX_SHEETS_PER_MESSAGE).map(fetchSheet));
    const ownFonts = styleTexts(document).flatMap((css) => readCss(css.replace(IMPORT, "")).fonts);
    const linkedFonts = linked.flatMap((url) =>
      (sheetWithImports(url) ?? []).flatMap((sheet) => sheet.fonts),
    );
    const used = fontsForText([...ownFonts, ...linkedFonts], document.body?.textContent ?? "");
    plans.set(fingerprint, { sheets: linked, fonts: used }, 1);
    await Promise.all(used.map((spec) => fetchFont(spec.url)));
  })();
  const prepared = withinWait(work).finally(() => preparing.delete(fingerprint));
  preparing.set(fingerprint, prepared);
  return prepared;
}

/** Keeps a style element's text from ending the element early. */
function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function isStyleSheetLink(link: Element): boolean {
  return (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet");
}

/** A held sheet with the sheets it imports, as one text; null when it is not held now. */
function heldSheetText(url: string): string | null {
  const parts = sheetWithImports(url);
  if (parts === null) return null;
  return escapeStyle(parts.map((part) => part.text).join("\n"));
}

/** A message's own CSS with held imports written in, and remote imports and fonts taken out. */
function localCss(css: string): string {
  return css
    .replace(FONT_FACE, (face) => (/url\(\s*["']?data:/i.test(face) ? face : ""))
    .replace(IMPORT, (_statement, url: string) => heldSheetText(url) ?? "");
}

/**
 * A message's HTML as its frame is given it: every style sheet it links to or imports that is
 * held now is written in, keeping the link's media condition, and every other link, import and
 * font from the web is taken out, so nothing that changes the layout is fetched once the message
 * is shown. The fonts its text uses that are held come with it, to give the frame as bytes. A
 * message written without a sheet stays without it for that showing.
 */
export function framedHtml(html: string): {
  readonly html: string;
  readonly fonts: ReadonlyArray<ReadyFont>;
} {
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  for (const style of content.querySelectorAll("style")) {
    style.textContent = localCss(style.textContent ?? "");
  }
  for (const link of content.querySelectorAll("link")) {
    const href = link.getAttribute("href") ?? "";
    const held = isStyleSheetLink(link) ? heldSheetText(href) : null;
    if (held === null) {
      link.remove();
      continue;
    }
    const style = document.createElement("style");
    const media = link.getAttribute("media");
    if (media !== null) style.setAttribute("media", media);
    style.textContent = held;
    link.replaceWith(style);
  }
  const plan = plans.get(bodyFingerprint(html));
  const ready = (plan?.fonts ?? []).flatMap((spec) => {
    const bytes = fonts.get(spec.url);
    return bytes === undefined ? [] : [{ spec, bytes }];
  });
  return { html: template.innerHTML, fonts: ready };
}

/**
 * The preparation still under way for a body, which its frame waits for before it is written;
 * null once the body has been prepared, or when nothing is preparing it.
 */
export function whenPrepared(html: string): Promise<void> | null {
  const fingerprint = bodyFingerprint(html);
  if (plans.get(fingerprint) !== undefined) return null;
  return preparing.get(fingerprint) ?? null;
}
