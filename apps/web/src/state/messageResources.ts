import {
  MESSAGE_RESOURCE_KIND_PARAM,
  MESSAGE_RESOURCE_PATH,
  MESSAGE_RESOURCE_URL_PARAM,
  type MessageResourceKind,
} from "@maildust/contracts";

import { resolveServerUrl } from "../rpc/connection";

/** A font a message declares, with what the browser needs to use it for the right text. */
export interface FontSpec {
  readonly family: string;
  readonly url: string;
  readonly weight: string;
  readonly style: string;
  readonly stretch: string;
  readonly unicodeRange: string;
  /** The `@media` and `@supports` conditions around the font, all of which must hold to use it. */
  readonly conditions: ReadonlyArray<FontCondition>;
}

export interface FontCondition {
  readonly kind: "media" | "supports";
  readonly text: string;
}

/** A font ready to hand to a frame: its declaration and its bytes. */
export interface ReadyFont {
  readonly spec: FontSpec;
  readonly bytes: ArrayBuffer;
}

/**
 * What comes before a sheet's rules, in order: `@layer` statements, which set the order of its
 * layers, and the sheets it imports, which apply where they stand among them.
 */
type PreludePart =
  | { readonly kind: "layer"; readonly text: string }
  | { readonly kind: "import"; readonly url: string };

interface Sheet {
  readonly prelude: ReadonlyArray<PreludePart>;
  /** The sheet's other rules without its fonts, which a frame is given as bytes instead. */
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
/** An import as the server writes it, at the start of what is left of a sheet. */
const LEADING_IMPORT = /^@import\s+url\(\s*"([^"]+)"\s*\)[^;]*;/i;
/** A layer statement, which may stand among the imports. */
const LEADING_LAYER = /^@layer\s+[^;{}]+;/i;
/** Marks the empty style elements a frame's markup carries, filled in through the DOM. */
const STYLE_SLOT = "data-message-style";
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

  clear() {
    this.entries.clear();
    this.total = 0;
  }
}

const sheets = new SizedCache<Sheet>(MAX_SHEET_CHARACTERS);
const fonts = new SizedCache<ArrayBuffer>(MAX_FONT_BYTES);
const plans = new SizedCache<Plan>(MAX_PLANS);
const fetching = new Map<string, Promise<void>>();
const preparing = new Map<string, Promise<void>>();

/** Releases cached message style sheets, web font buffers and preparation plans to reclaim memory. */
export function clearMessageResourceCaches(): void {
  sheets.clear();
  fonts.clear();
  plans.clear();
}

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

/** A group of CSS rules: a sheet, or a rule that holds rules, such as `@media` or `@supports`. */
interface RuleGroup {
  readonly cssRules: CSSRuleList;
  deleteRule(index: number): void;
}

/**
 * The order of what comes before CSS's rules, where imports apply: its layer statements and the
 * sheets it imports. Reading, never editing; the statements' text comes from the CSS parser.
 */
function leadingOrder(css: string): ReadonlyArray<"layer" | { readonly url: string }> {
  const found: Array<"layer" | { readonly url: string }> = [];
  let rest = css;
  for (;;) {
    rest = rest.replace(/^(?:\s+|\/\*[\s\S]*?\*\/|@charset\s+"[^"]*"\s*;)+/i, "");
    const layer = LEADING_LAYER.exec(rest);
    if (layer !== null) {
      found.push("layer");
      rest = rest.slice(layer[0].length);
      continue;
    }
    const match = LEADING_IMPORT.exec(rest);
    if (match === null) return found;
    found.push({ url: match[1] ?? "" });
    rest = rest.slice(match[0].length);
  }
}

/** The style sheets CSS imports, in order. */
function leadingImports(css: string): ReadonlyArray<string> {
  return leadingOrder(css).flatMap((part) => (part === "layer" ? [] : [part.url]));
}

function fontSpecOf(
  rule: CSSFontFaceRule,
  conditions: ReadonlyArray<FontCondition>,
): FontSpec | null {
  const url = bestSource(rule.style.getPropertyValue("src"));
  if (url === null) return null;
  return {
    family: unquoted(rule.style.getPropertyValue("font-family")),
    url,
    weight: rule.style.getPropertyValue("font-weight") || "normal",
    style: rule.style.getPropertyValue("font-style") || "normal",
    stretch: rule.style.getPropertyValue("font-stretch") || "normal",
    unicodeRange: rule.style.getPropertyValue("unicode-range") || "U+0-10FFFF",
    conditions,
  };
}

/** The condition a group of rules adds for what is inside it, if it is one a frame can check. */
function conditionOf(rule: CSSGroupingRule): FontCondition | null {
  if (rule instanceof CSSMediaRule) return { kind: "media", text: rule.media.mediaText };
  if (rule instanceof CSSSupportsRule) return { kind: "supports", text: rule.conditionText };
  return null;
}

/**
 * Takes every font from the web out of a group of rules, at any depth, and notes it, so the frame
 * can be given it as bytes. A font the message carries inside itself stays.
 */
function takeOutWebFonts(
  group: RuleGroup,
  found: Array<FontSpec>,
  conditions: ReadonlyArray<FontCondition> = [],
) {
  for (let index = group.cssRules.length - 1; index >= 0; index -= 1) {
    const rule = group.cssRules[index];
    if (rule instanceof CSSFontFaceRule) {
      const spec = fontSpecOf(rule, conditions);
      if (spec !== null) found.unshift(spec);
      const carriesItsOwn = /url\(\s*["']?data:/i.test(rule.style.getPropertyValue("src"));
      if (!carriesItsOwn) group.deleteRule(index);
      continue;
    }
    if (rule instanceof CSSGroupingRule) {
      const condition = conditionOf(rule);
      takeOutWebFonts(rule, found, condition === null ? conditions : [...conditions, condition]);
    }
  }
}

/**
 * Reads CSS with the browser's own CSS parser, which loads nothing, and gives back its rules
 * without fonts from the web, serialised from the rules, with those fonts and what it imports.
 */
function readCss(css: string): Sheet {
  const order = leadingOrder(css);
  const imports = leadingImports(css);
  const parsed = new CSSStyleSheet();
  try {
    parsed.replaceSync(css);
  } catch {
    return { prelude: [], text: "", fonts: [], imports };
  }
  const declared: Array<FontSpec> = [];
  takeOutWebFonts(parsed, declared);
  const rules = [...parsed.cssRules];
  const firstOther = rules.findIndex((rule) => !(rule instanceof CSSLayerStatementRule));
  const layerStatements = rules.slice(0, firstOther === -1 ? rules.length : firstOther);
  let nextLayer = 0;
  const prelude = order.flatMap((part): Array<PreludePart> => {
    if (part !== "layer") return [{ kind: "import", url: part.url }];
    const statement = layerStatements[nextLayer];
    nextLayer += 1;
    return statement === undefined ? [] : [{ kind: "layer", text: statement.cssText }];
  });
  return {
    prelude,
    text: rules
      .slice(layerStatements.length)
      .map((rule) => rule.cssText)
      .join("\n"),
    fonts: declared,
    imports,
  };
}

/** CSS from its prelude, with each import written in where it stands, and its rules. */
function composedCss(sheet: Sheet, importedText: (url: string) => string | null): string {
  const parts = sheet.prelude.map((part) =>
    part.kind === "layer" ? part.text : (importedText(part.url) ?? ""),
  );
  return [...parts, sheet.text].filter((part) => part !== "").join("\n");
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
      spec.unicodeRange.length +
      spec.conditions.reduce((length, condition) => length + condition.text.length, 0),
    0,
  );
  const prelude = sheet.prelude.reduce(
    (total, part) => total + (part.kind === "layer" ? part.text.length : part.url.length),
    0,
  );
  return prelude + sheet.text.length + imports + declared + 1;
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

/** A style sheet a message uses, and the media its link or style element limits it to. */
interface SheetUse {
  readonly url: string;
  readonly media: string | null;
}

/** The sheets a parsed message imports from its own style and links to, with their media. */
function sheetUses(document: Document): ReadonlyArray<SheetUse> {
  const uses: Array<SheetUse> = [];
  for (const style of document.querySelectorAll("style")) {
    const media = style.getAttribute("media");
    for (const url of leadingImports(style.textContent ?? "")) uses.push({ url, media });
  }
  for (const link of document.querySelectorAll("link")) {
    const href = link.getAttribute("href") ?? "";
    if (isStyleSheetLink(link) && /^https:\/\//i.test(href)) {
      uses.push({ url: href, media: link.getAttribute("media") });
    }
  }
  return uses.filter((use) => use.url !== "");
}

/** A font limited, as well, to the media its sheet is limited to. */
function withinMedia(spec: FontSpec, media: string | null): FontSpec {
  const unlimited = media === null || media.trim() === "" || media.trim().toLowerCase() === "all";
  if (unlimited) return spec;
  return { ...spec, conditions: [{ kind: "media", text: media }, ...spec.conditions] };
}

/** The style sheets a parsed message links to and imports, in the order they apply. */
function linkedSheets(uses: ReadonlyArray<SheetUse>): ReadonlyArray<string> {
  return [...new Set(uses.map((use) => use.url))].slice(0, MAX_SHEETS_PER_MESSAGE);
}

function withinWait(work: Promise<unknown>): Promise<void> {
  const waited = new Promise<void>((resolve) => setTimeout(resolve, RESOURCE_WAIT_MILLIS));
  return Promise.race([work.then(() => undefined), waited]);
}

/**
 * Fetches, through the local server, the style sheets a parsed message links to and the fonts its
 * text uses, and keeps them, so the message's frame has them the moment it is written. Resolves,
 * and the message counts as prepared, once all of them are held or the short wait has passed.
 */
export function prepareResources(html: string, document: Document): Promise<void> {
  const fingerprint = bodyFingerprint(html);
  const inFlight = preparing.get(fingerprint);
  if (inFlight !== undefined) return inFlight;
  const uses = sheetUses(document);
  const linked = linkedSheets(uses);
  let used: ReadonlyArray<FontSpec> = [];
  const work = (async () => {
    await Promise.all(linked.map(fetchSheet));
    const imported = linked.flatMap((url) => sheets.get(url)?.imports ?? []);
    await Promise.all(imported.slice(0, MAX_SHEETS_PER_MESSAGE).map(fetchSheet));
    const ownFonts = [...document.querySelectorAll("style")].flatMap((style) =>
      readCss(style.textContent ?? "").fonts.map((spec) =>
        withinMedia(spec, style.getAttribute("media")),
      ),
    );
    const linkedFonts = uses.flatMap((use) =>
      (sheetWithImports(use.url) ?? []).flatMap((sheet) =>
        sheet.fonts.map((spec) => withinMedia(spec, use.media)),
      ),
    );
    used = fontsForText([...ownFonts, ...linkedFonts], document.body?.textContent ?? "");
    await Promise.all(used.map((spec) => fetchFont(spec.url)));
  })();
  void work.then(() => {
    plans.set(fingerprint, { sheets: linked, fonts: used }, 1);
  });
  const prepared = withinWait(work).finally(() => {
    plans.set(fingerprint, { sheets: linked, fonts: used }, 1);
    preparing.delete(fingerprint);
  });
  preparing.set(fingerprint, prepared);
  return prepared;
}

/** Prepares a body no one else is preparing, such as a signature or a quoted message. */
export function prepareFrameResources(html: string): Promise<void> {
  return prepareResources(html, new DOMParser().parseFromString(html, "text/html"));
}

function isStyleSheetLink(link: Element): boolean {
  return (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet");
}

/** A held sheet with the sheets it imports, as one text; null when it is not held now. */
function heldSheetText(url: string): string | null {
  const sheet = sheets.get(url);
  if (sheet === undefined) return null;
  return composedCss(sheet, (address) => {
    const found = sheets.get(address);
    return found === undefined ? null : composedCss(found, () => null);
  });
}

/** A message's own CSS with the held sheets it imports first and its fonts from the web out. */
function localCss(css: string): string {
  return composedCss(readCss(css), heldSheetText);
}

/** A style a frame is given through the DOM, never through its markup. */
export interface FrameStyle {
  readonly css: string;
  readonly media: string | null;
}

/**
 * A message's HTML as its frame is given it. Each of its style elements, and each link to a style
 * sheet that is held now, becomes an empty style element in the markup, and its CSS, read with
 * the browser's CSS parser and without fonts from the web, comes apart from it, to attach through
 * the DOM once the markup is written, so no CSS text is ever read as markup. Every other link is
 * taken out. The fonts its text uses that are held come with it, to give the frame as bytes. A
 * message written without a sheet stays without it for that showing.
 */
export function framedHtml(html: string): {
  readonly html: string;
  readonly styles: ReadonlyArray<FrameStyle>;
  readonly fonts: ReadonlyArray<ReadyFont>;
} {
  const template = document.createElement("template");
  template.innerHTML = html;
  const styles: Array<FrameStyle> = [];
  const slotFor = (element: Element, css: string) => {
    const slot = document.createElement("style");
    slot.setAttribute(STYLE_SLOT, String(styles.length));
    styles.push({ css, media: element.getAttribute("media") });
    element.replaceWith(slot);
  };
  for (const element of template.content.querySelectorAll("style, link")) {
    if (element.localName === "style") {
      slotFor(element, localCss(element.textContent ?? ""));
      continue;
    }
    const held = isStyleSheetLink(element)
      ? heldSheetText(element.getAttribute("href") ?? "")
      : null;
    if (held === null) element.remove();
    else slotFor(element, held);
  }
  const plan = plans.get(bodyFingerprint(html));
  const ready = (plan?.fonts ?? []).flatMap((spec) => {
    const bytes = fonts.get(spec.url);
    return bytes === undefined ? [] : [{ spec, bytes }];
  });
  return { html: template.innerHTML, styles, fonts: ready };
}

/** Fills a written frame's empty style elements with their CSS, through the DOM. */
export function attachStyles(document: Document, styles: ReadonlyArray<FrameStyle>) {
  for (const slot of document.querySelectorAll(`style[${STYLE_SLOT}]`)) {
    const style = styles[Number(slot.getAttribute(STYLE_SLOT))];
    slot.removeAttribute(STYLE_SLOT);
    if (style === undefined) continue;
    if (style.media !== null) slot.setAttribute("media", style.media);
    slot.textContent = style.css;
  }
}

/**
 * The preparation of a body, which its frame waits for before it is written; null once the body
 * has been prepared. A body nothing is preparing yet, such as a signature, starts now.
 */
export function whenPrepared(html: string): Promise<void> | null {
  const fingerprint = bodyFingerprint(html);
  if (plans.get(fingerprint) !== undefined) return null;
  return preparing.get(fingerprint) ?? prepareFrameResources(html);
}
