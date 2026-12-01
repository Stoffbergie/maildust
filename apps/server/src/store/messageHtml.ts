import sanitizeHtml from "sanitize-html";

import { repairedHtml } from "./htmlRepair.ts";

/** The elements a message may keep; everything else is removed, or kept as text. */
export const ALLOWED_TAGS = [
  "a",
  "abbr",
  "address",
  "b",
  "bdi",
  "bdo",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "link",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "style",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "u",
  "ul",
  "wbr",
];

export const SHARED_ATTRIBUTES = [
  "style",
  "class",
  "id",
  "align",
  "valign",
  "dir",
  "lang",
  "title",
  "width",
  "height",
  "bgcolor",
  "color",
  "border",
  "cellpadding",
  "cellspacing",
  "colspan",
  "rowspan",
  "nowrap",
];

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  zwnj: "",
  zwj: "",
  shy: "",
};

/** Content id to `data:` URI, for inline images a message refers to as `cid:`. */
export type InlineImages = ReadonlyMap<string, string>;

export interface SanitizeOptions {
  readonly inlineImages: InlineImages;
}

const REMOTE_SOURCE = /^https?:\/\//i;
const CSS_ESCAPES = /\\[0-9a-f]{1,6}\s?|\\./gi;
/** Tags whose text is never part of what a message shows, dropped with their contents. */
const HIDDEN_TEXT_TAGS = ["script", "style", "textarea", "option", "xmp", "title"];
/** A line of plain text in a div just before a quote, where Mailbridge writes its attribution. */
const LINE_BEFORE_QUOTE = /<div>([^<>]*)<\/div>(?=<blockquote type="cite")/g;
/**
 * The attribution Mailbridge wrote before it marked the line itself: "On Tue, Dec 1, 2026, 4:35 PM,
 * Name <address> wrote:", with the date as the composer formats it, weekday, month, day, year and
 * time, and the address in angle brackets.
 */
const MAILBRIDGE_ATTRIBUTION =
  /^On [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4},? (?:at )?\d{1,2}:\d{2}(?:[ \u00a0\u202f]?[AP]M)?, [^<>]+ <[^\s<>@]+@[^\s<>]+> wrote:$/;
const MAX_ATTRIBUTION_LENGTH = 300;
/** The class mail clients give that line, so it folds away with the quote. */
const ATTRIBUTION_CLASS = "moz-cite-prefix";

/**
 * Whether a line is exactly the attribution Mailbridge wrote, as replies sent before carry it.
 * The line's text is compared, not its markup, so a name the composer escaped still matches.
 */
function isMailbridgeAttribution(markup: string): boolean {
  if (markup.length > MAX_ATTRIBUTION_LENGTH) return false;
  return MAILBRIDGE_ATTRIBUTION.test(decodeEntities(markup));
}

function contentIdOf(url: string): string | null {
  const match = /^cid:(.+)$/i.exec(url.trim());
  if (match === null) return null;
  return (match[1] ?? "").replace(/^<|>$/g, "");
}

/** A source an image, font or stylesheet may load from: the web, the message itself or data. */
function resolveSource(source: string, inlineImages: InlineImages): string | null {
  const trimmed = source.trim();
  const contentId = contentIdOf(trimmed);
  if (contentId !== null) return inlineImages.get(contentId) ?? null;
  if (/^data:/i.test(trimmed)) return trimmed;
  if (REMOTE_SOURCE.test(trimmed)) return trimmed;
  return null;
}

/**
 * Removes everything in CSS that could run code: legacy `expression()` and bindings, and any
 * `url()` or `@import` that is not the web, the message itself or data. Escapes are dropped first
 * so a disguised `url(` cannot slip past. Remote images, fonts and stylesheets stay.
 */
function cleanCss(css: string, inlineImages: InlineImages): string {
  return css
    .replace(CSS_ESCAPES, "")
    .replace(/@import[^;]*;?/gi, (statement) => {
      const url = /https?:\/\/[^'")\s;]+/i.exec(statement)?.[0];
      return url === undefined ? "" : `@import url("${url}");`;
    })
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote, url: string) => {
      const source = resolveSource(url, inlineImages);
      return source === null ? "none" : `url("${source.replace(/["\\\n]/g, "")}")`;
    })
    .replace(/expression\s*\(/gi, "(")
    .replace(/(?:-moz-binding|behavior)\s*:[^;"}]*/gi, "");
}

/**
 * A style sheet a message links to, made safe the way the message's own style is. Its addresses
 * are made absolute against the sheet's own address first, so they keep working once the sheet
 * is written into the message.
 */
export function cleanLinkedStyleSheet(css: string, sheetUrl: string): string {
  const absolute = (address: string): string => {
    try {
      const resolved = new URL(address.trim(), sheetUrl);
      return REMOTE_SOURCE.test(resolved.href) ? resolved.href : "";
    } catch {
      return "";
    }
  };
  const resolved = css
    .replace(CSS_ESCAPES, "")
    .replace(
      /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?/gi,
      (_match, _quote, url: string) => `@import url("${absolute(url)}")`,
    )
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, _quote, url: string) =>
      /^data:/i.test(url.trim()) ? match : `url("${absolute(url)}")`,
    );
  return cleanCss(resolved, new Map());
}

/**
 * A message's `<body>` as a block that keeps what the sender put on it: its classes, its style
 * and its `bgcolor`. The page background, and the dark variant a message hangs on a body class,
 * would otherwise be lost with the tag.
 */
function pageBlock(attributes: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
  const { bgcolor, style, ...rest } = attributes;
  const background = bgcolor === undefined ? "" : `background-color:${bgcolor};`;
  return { ...rest, style: `${background}${style ?? ""}` };
}

/** The attributes a message's elements may keep: the shared ones, and these on their own tags. */
export const ALLOWED_ATTRIBUTES: Record<string, Array<string>> = {
  "*": SHARED_ATTRIBUTES,
  a: ["href", "name", "target", "rel"],
  blockquote: ["type"],
  img: ["src", "alt"],
  link: ["rel", "href", "type", "media"],
  font: ["face", "size"],
  ol: ["start", "type"],
  li: ["value"],
  table: ["background"],
  td: ["background"],
  th: ["background"],
};

/**
 * Sanitises a message's HTML for display: no scripts and no event handlers. Remote images, fonts
 * and stylesheets stay, so a message looks the way its sender made it. Images referenced by
 * content id are inlined from the message itself. The document's title is not shown, and its
 * body becomes a block that keeps the page's own colours. A quote keeps its `type="cite"`, and the
 * attribution an older Mailbridge reply wrote before one is marked the way mail clients mark it,
 * so both fold away.
 */
export function sanitizeMessageHtml(html: string, options: SanitizeOptions): string | null {
  const { inlineImages } = options;
  const withAttributionMarked = html.replace(LINE_BEFORE_QUOTE, (line, text: string) =>
    isMailbridgeAttribution(text) ? `<div class="${ATTRIBUTION_CLASS}">${text}</div>` : line,
  );
  const repaired = repairedHtml(withAttributionMarked);
  if (repaired === null) return null;
  const cleanStyle = (attributes: sanitizeHtml.Attributes) => {
    const { style, background, ...rest } = attributes;
    const cleaned: sanitizeHtml.Attributes = { ...rest };
    if (style !== undefined) cleaned.style = cleanCss(style, inlineImages);
    const backgroundSource =
      background === undefined ? null : resolveSource(background, inlineImages);
    if (backgroundSource !== null) cleaned.background = backgroundSource;
    return cleaned;
  };
  const sanitized = sanitizeHtml(repaired, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["data", "http", "https"], link: ["http", "https"] },
    allowProtocolRelative: false,
    allowVulnerableTags: true,
    nonTextTags: HIDDEN_TEXT_TAGS,
    exclusiveFilter: (frame) =>
      frame.tag === "link" && (frame.attribs.rel ?? "").toLowerCase() !== "stylesheet",
    transformTags: {
      "*": (tagName, attributes) => ({ tagName, attribs: cleanStyle(attributes) }),
      body: (_tagName, attributes) => ({
        tagName: "div",
        attribs: cleanStyle(pageBlock(attributes)),
      }),
      a: (tagName, attributes) => ({
        tagName,
        attribs: { ...cleanStyle(attributes), rel: "noopener noreferrer" },
      }),
      img: (tagName, attributes) => {
        const { src, ...rest } = cleanStyle(attributes);
        const source = src === undefined ? null : resolveSource(src, inlineImages);
        return { tagName, attribs: source === null ? rest : { ...rest, src: source } };
      },
    },
  });
  return sanitized.replace(
    /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_match, open: string, css: string, close: string) =>
      `${open}${cleanCss(css, inlineImages)}${close}`,
  );
}

function characterFor(codePoint: number): string {
  const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
  if (codePoint > 0x10ffff || isSurrogate) return "\uFFFD";
  return String.fromCodePoint(codePoint);
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) {
      return characterFor(Number.parseInt(name.slice(2), 16) || 0x20);
    }
    if (name.startsWith("#")) return characterFor(Number.parseInt(name.slice(1), 10) || 0x20);
    return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
  });
}

/** Plain text from HTML, for search and snippets. Not for display. */
export function htmlToPlainText(html: string): string {
  const withoutHidden = html
    .replace(/<(style|script|head|title)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const withBreaks = withoutHidden
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote|table)>/gi, "\n");
  return decodeEntities(withBreaks.replace(/<[^>]*>/g, " "))
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}
