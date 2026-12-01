/**
 * What a message's HTML is made of, read from the sanitised HTML the server sends. Sanitised HTML
 * is re-serialised with every attribute quoted, so it can be read as a flat run of tags and text.
 * Everything but the style sheets is counted from what the sender wrote themselves, not from a
 * message they quoted.
 */

import { QUOTE_CLASS_NAMES, QUOTE_START_IDS } from "./quotedMail.ts";
export interface MessageFeatures {
  readonly textLength: number;
  readonly tables: number;
  readonly images: number;
  readonly largeImages: number;
  readonly trackingImages: number;
  /** The widest fixed width a block declares, in pixels: a designed column is 500 to 700. */
  readonly fixedWidth: number;
  /** Backgrounds that are a colour, not a white, grey or black. */
  readonly brandBackgrounds: number;
  /** Backgrounds dark enough to be a dark page or a dark band. */
  readonly darkBackgrounds: number;
  /** Backgrounds that are a light grey or tint: a panel on the page. */
  readonly panelBackgrounds: number;
  readonly backgroundImages: number;
  readonly brandTextColors: number;
  /** Links drawn as buttons: filled, or padded blocks with rounded corners. */
  readonly buttons: number;
  /** Fonts the message downloads, from its own `@font-face` rules or a font service. */
  readonly webFonts: number;
  readonly mediaQueries: number;
  readonly hasDarkVariant: boolean;
  readonly hiddenPreheader: boolean;
  /** Class names and ids a mail program gives the parts of a message a person wrote. */
  readonly hasMailProgramMarks: boolean;
  readonly hasQuote: boolean;
}

/**
 * How a message is shown. `written` is mail a person wrote, set in the app's type and colours.
 * `notice` is a notification that is mostly text, also set in the app's theme. `designed` is
 * mail its sender laid out, shown as it was sent.
 */
export type MessageKind = "written" | "notice" | "designed";

export interface MessageLook {
  readonly kind: MessageKind;
  /** The design signals found, for explaining a decision. */
  readonly signals: ReadonlyArray<DesignSignal>;
  readonly hasDarkVariant: boolean;
}

export type DesignSignal =
  | "brandBackground"
  | "darkBackground"
  | "backgroundImage"
  | "largeImage"
  | "webFont"
  | "pictures"
  | "button"
  | "column";

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface OpenElement {
  readonly tag: string;
  readonly hidden: boolean;
  readonly quoted: boolean;
}

const TAG_NAME = /^(\/?)([a-zA-Z][a-zA-Z0-9]*)/;
const ATTRIBUTE = /([^\s=>/]+)(?:="([^"]*)")?/g;
const VOID_TAGS = new Set(["br", "img", "hr", "col", "wbr", "link", "input", "meta", "area"]);

const NAMED_COLORS: Readonly<Record<string, Rgb>> = {
  white: { r: 255, g: 255, b: 255 },
  black: { r: 0, g: 0, b: 0 },
  red: { r: 255, g: 0, b: 0 },
  blue: { r: 0, g: 0, b: 255 },
  navy: { r: 0, g: 0, b: 128 },
  green: { r: 0, g: 128, b: 0 },
  gray: { r: 128, g: 128, b: 128 },
  grey: { r: 128, g: 128, b: 128 },
  silver: { r: 192, g: 192, b: 192 },
  whitesmoke: { r: 245, g: 245, b: 245 },
  gainsboro: { r: 220, g: 220, b: 220 },
  lightgray: { r: 211, g: 211, b: 211 },
  lightgrey: { r: 211, g: 211, b: 211 },
  darkgray: { r: 169, g: 169, b: 169 },
  darkgrey: { r: 169, g: 169, b: 169 },
  dimgray: { r: 105, g: 105, b: 105 },
  purple: { r: 128, g: 0, b: 128 },
  orange: { r: 255, g: 165, b: 0 },
  yellow: { r: 255, g: 255, b: 0 },
  maroon: { r: 128, g: 0, b: 0 },
  teal: { r: 0, g: 128, b: 128 },
};

const MAIL_PROGRAM_MARKS =
  /(gmail_quote|gmail_signature|gmail_attr|gmail_default|WordSection1|MsoNormal|divRplyFwdMsg|appendonsend|elementToProof|Apple-interchange-newline|moz-cite-prefix|moz-signature|yahoo_quoted|protonmail_signature_block|ms-outlook-mobile-signature|AppleOriginalContents|zmail_extra|-webkit-nbsp-mode)/;
const QUOTE_CLASSES = new RegExp(`\\b(${QUOTE_CLASS_NAMES.join("|")})\\b`);
/** Outlook marks the start of the quoted message; everything after it is quoted. */
const QUOTE_STARTS = new Set(QUOTE_START_IDS);

const BRAND_COLORFULNESS = 40;
const DARK_LIGHTNESS = 0.3;
const PANEL_LIGHTNESS = 0.97;
const COLUMN_MIN_WIDTH = 480;
const COLUMN_MAX_WIDTH = 900;
const LARGE_IMAGE_WIDTH = 200;
const LARGE_IMAGE_HEIGHT = 150;
const PICTURES_FOR_A_DESIGN = 3;

function decodeAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function attributesOf(source: string): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = match[1];
    if (name === undefined) continue;
    attributes.set(name.toLowerCase(), decodeAttribute(match[2] ?? ""));
  }
  return attributes;
}

/** A CSS colour as red, green and blue, or null when it is see-through, a variable or unknown. */
/** A colour declaration is short; anything longer is cut before it is looked through. */
const MAX_COLOR_VALUE = 200;

function parseCssColor(value: string): Rgb | null {
  const trimmed = value
    .slice(0, MAX_COLOR_VALUE)
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  const hex = /^#([0-9a-f]{3,8})$/.exec(trimmed)?.[1];
  if (hex !== undefined) {
    if (hex.length === 3 || hex.length === 4) {
      const digit = (index: number) => Number.parseInt((hex[index] ?? "0").repeat(2), 16);
      if (hex.length === 4 && digit(3) < 128) return null;
      return { r: digit(0), g: digit(1), b: digit(2) };
    }
    if (hex.length === 6 || hex.length === 8) {
      const pair = (index: number) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
      if (hex.length === 8 && pair(3) < 128) return null;
      return { r: pair(0), g: pair(1), b: pair(2) };
    }
    return null;
  }
  const functional = /^rgba?\(([^)]*)\)$/.exec(trimmed)?.[1];
  if (functional !== undefined) {
    const parts = functional.split(/[\s,/]+/).filter((part) => part !== "");
    const channel = (index: number) => {
      const part = parts[index] ?? "0";
      return part.endsWith("%") ? (Number.parseFloat(part) * 255) / 100 : Number.parseFloat(part);
    };
    const alphaPart = parts[3];
    if (alphaPart !== undefined) {
      const alpha = alphaPart.endsWith("%")
        ? Number.parseFloat(alphaPart) / 100
        : Number.parseFloat(alphaPart);
      if (alpha < 0.5) return null;
    }
    return { r: channel(0), g: channel(1), b: channel(2) };
  }
  return NAMED_COLORS[trimmed] ?? null;
}

function firstColorIn(value: string): Rgb | null {
  const direct = parseCssColor(value);
  if (direct !== null) return direct;
  for (const token of value
    .slice(0, MAX_COLOR_VALUE)
    .match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b[a-z]+\b/gi) ?? []) {
    const color = parseCssColor(token);
    if (color !== null) return color;
  }
  return null;
}

/** How far a colour is from grey, from 0 to 255. */
function colorfulness(color: Rgb): number {
  return Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
}

function lightness(color: Rgb): number {
  return (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
}

function isBrandColor(color: Rgb): boolean {
  return colorfulness(color) >= BRAND_COLORFULNESS && lightness(color) < 0.92;
}

function declarations(style: string): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  for (const part of style.split(";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    entries.push([part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim()]);
  }
  return entries;
}

function pixels(value: string | undefined): number {
  if (value === undefined) return 0;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i.exec(value);
  return match === null ? 0 : Number(match[1]);
}

function colorKey(color: Rgb): string {
  return `${Math.round(color.r)},${Math.round(color.g)},${Math.round(color.b)}`;
}

function isHiddenStyle(style: string): boolean {
  return (
    /display\s*:\s*none/i.test(style) ||
    (/max-height\s*:\s*0/i.test(style) && /overflow\s*:\s*hidden/i.test(style))
  );
}

interface SplitHtml {
  readonly markup: string;
  readonly sheets: string;
}

/**
 * Separates a message's style sheets from its markup in one pass forward, so neither can make the
 * other be read twice. A style block that is never closed runs to the end.
 */
function splitStyleSheets(html: string): SplitHtml {
  const lower = html.toLowerCase();
  let markup = "";
  let sheets = "";
  let at = 0;
  while (at < html.length) {
    const open = lower.indexOf("<style", at);
    if (open < 0) {
      markup += html.slice(at);
      break;
    }
    markup += html.slice(at, open);
    const openEnd = lower.indexOf(">", open);
    if (openEnd < 0) break;
    const close = lower.indexOf("</style>", openEnd);
    if (close < 0) {
      sheets += html.slice(openEnd + 1);
      break;
    }
    sheets += `${html.slice(openEnd + 1, close)}\n`;
    at = close + "</style>".length;
  }
  return { markup, sheets };
}

type Token =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tag";
      readonly closing: boolean;
      readonly tag: string;
      readonly attributes: string;
    };

/**
 * The tags and text of markup, in one pass forward. Each `>` is looked for once, so a tag that is
 * never closed costs no more than the text after it.
 */
function* tokensOf(markup: string): Generator<Token> {
  let at = 0;
  let nextClose = -1;
  while (at < markup.length) {
    const open = markup.indexOf("<", at);
    if (open < 0) {
      yield { kind: "text", text: markup.slice(at) };
      return;
    }
    if (open > at) yield { kind: "text", text: markup.slice(at, open) };
    if (nextClose < open) nextClose = markup.indexOf(">", open);
    if (nextClose < 0) {
      yield { kind: "text", text: markup.slice(open) };
      return;
    }
    const inside = markup.slice(open + 1, nextClose);
    const name = TAG_NAME.exec(inside);
    if (name === null || inside.includes("<")) {
      yield { kind: "text", text: "<" };
      at = open + 1;
      continue;
    }
    yield {
      kind: "tag",
      closing: name[1] === "/",
      tag: (name[2] ?? "").toLowerCase(),
      attributes: inside.slice(name[0].length).replace(/\/$/, ""),
    };
    at = nextClose + 1;
  }
}

/**
 * Counts the pieces of a style sheet that match, cut at `ends`: `}` for a rule with a block,
 * `;` or `}` for a statement such as `@import`. One pass, each piece looked at once.
 */
function countRules(sheets: string, ends: RegExp, isMatch: (rule: string) => boolean): number {
  let count = 0;
  for (const rule of sheets.toLowerCase().split(ends)) {
    if (isMatch(rule)) count += 1;
  }
  return count;
}

const FONT_SERVICES = /fonts\.googleapis|fonts\.bunny|typekit/;
const DARK_SCHEME = /prefers-color-scheme\s*:\s*dark/i;

/** Reads the features of a message's sanitised HTML. */
export function messageFeatures(html: string): MessageFeatures {
  const backgrounds = new Map<string, Rgb>();
  const textColors = new Map<string, Rgb>();
  const stack: Array<OpenElement> = [];
  let textLength = 0;
  let tables = 0;
  let images = 0;
  let largeImages = 0;
  let trackingImages = 0;
  let fixedWidth = 0;
  let backgroundImages = 0;
  let buttons = 0;
  let hiddenPreheader = false;
  let hasQuote = false;
  let quotedFromHere = false;
  let linkedFonts = 0;
  let linksDarkVariant = false;
  const { markup, sheets } = splitStyleSheets(html);

  const noteBackground = (value: string) => {
    const color = firstColorIn(value);
    if (color !== null) backgrounds.set(colorKey(color), color);
  };

  for (const token of tokensOf(markup)) {
    const parent = stack.at(-1);
    const parentHidden = parent?.hidden ?? false;
    const parentQuoted = (parent?.quoted ?? false) || quotedFromHere;
    if (token.kind === "text") {
      if (!parentHidden && !parentQuoted) {
        textLength += token.text.replace(/&[a-z#0-9]+;|\s/gi, "").length;
      }
      continue;
    }
    const tag = token.tag;
    if (token.closing) {
      const index = stack.findLastIndex((element) => element.tag === tag);
      if (index >= 0) stack.length = index;
      continue;
    }
    const attributes = attributesOf(token.attributes);
    if (tag === "link") {
      if (FONT_SERVICES.test(attributes.get("href") ?? "")) linkedFonts += 1;
      if (DARK_SCHEME.test(attributes.get("media") ?? "")) linksDarkVariant = true;
    }
    const style = attributes.get("style") ?? "";
    const className = attributes.get("class") ?? "";
    const id = attributes.get("id") ?? "";
    const startsQuote = QUOTE_STARTS.has(id);
    const isQuote =
      (tag === "blockquote" && attributes.get("type") === "cite") || QUOTE_CLASSES.test(className);
    if (startsQuote || isQuote) hasQuote = true;
    if (startsQuote) quotedFromHere = true;
    const hidden = parentHidden || isHiddenStyle(style);
    const quoted = parentQuoted || isQuote || startsQuote;
    if (!VOID_TAGS.has(tag)) stack.push({ tag, hidden, quoted });
    if (hidden && !parentHidden && images === 0 && textLength < 40) hiddenPreheader = true;
    if (quoted) continue;

    const entries = declarations(style);
    const styleOf = (name: string) => entries.find(([key]) => key === name)?.[1];
    if (tag === "table") tables += 1;
    const bgcolor = attributes.get("bgcolor");
    if (bgcolor !== undefined) noteBackground(bgcolor);
    if (attributes.has("background")) backgroundImages += 1;
    if (tag !== "img") {
      const width = Math.max(pixels(attributes.get("width")), pixels(styleOf("width")));
      for (const candidate of [width, pixels(styleOf("max-width"))]) {
        if (candidate >= COLUMN_MIN_WIDTH && candidate <= COLUMN_MAX_WIDTH) {
          fixedWidth = Math.max(fixedWidth, candidate);
        }
      }
    }
    for (const [property, value] of entries) {
      if (property === "background-color") noteBackground(value);
      if (property === "background") {
        noteBackground(value);
        if (/url\(/i.test(value)) backgroundImages += 1;
      }
      if (property === "background-image" && /url\(/i.test(value)) backgroundImages += 1;
      if (property === "color") {
        const color = parseCssColor(value);
        if (color !== null) textColors.set(colorKey(color), color);
      }
    }
    if (tag === "img" && !hidden) {
      images += 1;
      const imageWidth = Math.max(pixels(attributes.get("width")), pixels(styleOf("width")));
      const imageHeight = Math.max(pixels(attributes.get("height")), pixels(styleOf("height")));
      const isTiny = (imageWidth > 0 && imageWidth <= 3) || (imageHeight > 0 && imageHeight <= 3);
      if (isTiny) trackingImages += 1;
      if (imageWidth >= LARGE_IMAGE_WIDTH || imageHeight >= LARGE_IMAGE_HEIGHT) largeImages += 1;
    }
    if (tag === "a") {
      const background = styleOf("background-color") ?? styleOf("background");
      const filled = background !== undefined && firstColorIn(background) !== null;
      const isBlock = /inline-block|block/i.test(styleOf("display") ?? "");
      const padded = (styleOf("padding") ?? "").trim() !== "";
      const rounded = /border-radius/i.test(style);
      if (filled || (isBlock && padded && rounded)) buttons += 1;
    }
  }

  const downloadedFaces = countRules(sheets, /}/, (rule) => {
    const face = rule.indexOf("@font-face");
    return face >= 0 && rule.indexOf("url(", face) >= 0;
  });
  const importedFonts = countRules(
    sheets,
    /[;}]/,
    (rule) => rule.includes("@import") && FONT_SERVICES.test(rule),
  );
  const backgroundList = [...backgrounds.values()];
  return {
    textLength,
    tables,
    images,
    largeImages,
    trackingImages,
    fixedWidth,
    brandBackgrounds: backgroundList.filter(isBrandColor).length,
    darkBackgrounds: backgroundList.filter((color) => lightness(color) < DARK_LIGHTNESS).length,
    panelBackgrounds: backgroundList.filter(
      (color) =>
        !isBrandColor(color) &&
        lightness(color) >= DARK_LIGHTNESS &&
        lightness(color) < PANEL_LIGHTNESS,
    ).length,
    backgroundImages,
    brandTextColors: [...textColors.values()].filter(isBrandColor).length,
    buttons,
    webFonts: downloadedFaces + linkedFonts + importedFonts,
    mediaQueries: (sheets.match(/@media/gi) ?? []).length,
    hasDarkVariant: linksDarkVariant || DARK_SCHEME.test(sheets),
    hiddenPreheader,
    hasMailProgramMarks: MAIL_PROGRAM_MARKS.test(html),
    hasQuote,
  };
}

/** The design signals in what the sender wrote themselves. */
export function designSignals(features: MessageFeatures): ReadonlyArray<DesignSignal> {
  const signals: Array<DesignSignal> = [];
  const pictures = features.images - features.trackingImages;
  if (features.brandBackgrounds > 0) signals.push("brandBackground");
  if (features.darkBackgrounds > 0) signals.push("darkBackground");
  if (features.backgroundImages > 0) signals.push("backgroundImage");
  if (features.largeImages > 0) signals.push("largeImage");
  if (features.webFonts > 0) signals.push("webFont");
  if (pictures >= PICTURES_FOR_A_DESIGN) signals.push("pictures");
  if (features.buttons > 0) signals.push("button");
  if (features.fixedWidth > 0 && features.tables > 0) signals.push("column");
  return signals;
}

/** Decides how a message is shown from what its HTML is made of. */
export function lookOfFeatures(features: MessageFeatures): MessageLook {
  const signals = designSignals(features);
  const look = (kind: MessageKind): MessageLook => ({
    kind,
    signals,
    hasDarkVariant: features.hasDarkVariant,
  });
  if (features.hasMailProgramMarks && signals.length < 2) return look("written");
  if (signals.length === 0) {
    return look(features.tables <= 1 ? "written" : "notice");
  }
  if (signals.length === 1 && (signals[0] === "column" || signals[0] === "pictures")) {
    return look("notice");
  }
  return look("designed");
}

/** Decides how a message is shown from its sanitised HTML. */
export function messageLook(html: string): MessageLook {
  return lookOfFeatures(messageFeatures(html));
}
