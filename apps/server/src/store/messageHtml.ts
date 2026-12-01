import { parse, serialize } from "parse5";
import sanitizeHtml from "sanitize-html";

const ALLOWED_TAGS = [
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

const SHARED_ATTRIBUTES = [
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

/**
 * The message's HTML as a browser builds it. Mail is often malformed, such as closing a cell
 * that is not open, and a browser repairs it by the HTML standard's rules; the sanitiser's own
 * parser repairs it differently and can move part of a design out of the table that holds it.
 * Parsing by the standard first gives the sanitiser well-formed markup with the browser's tree.
 * It is parsed in standards mode, as the reader's frame shows every message, whatever doctype
 * the message names. A message that is only a fragment stays one: its parts come back without
 * the page the parser puts around them.
 */
function asBrowserBuildsIt(html: string): string {
  const withoutDoctype = html.replace(/^\s*<!doctype[^>]*>/i, "");
  const document = parse(`<!DOCTYPE html>${withoutDoctype}`);
  if (/<body[\s>]/i.test(html)) return serialize(document);
  const root = document.childNodes.find((node) => node.nodeName === "html");
  if (root === undefined || !("childNodes" in root)) return serialize(document);
  return root.childNodes.map((part) => ("childNodes" in part ? serialize(part) : "")).join("");
}

/**
 * Sanitises a message's HTML for display: no scripts and no event handlers. Remote images, fonts
 * and stylesheets stay, so a message looks the way its sender made it. Images referenced by
 * content id are inlined from the message itself. The document's title is not shown, and its
 * body becomes a block that keeps the page's own colours.
 */
export function sanitizeMessageHtml(html: string, options: SanitizeOptions): string {
  const { inlineImages } = options;
  const cleanStyle = (attributes: sanitizeHtml.Attributes) => {
    const { style, background, ...rest } = attributes;
    const cleaned: sanitizeHtml.Attributes = { ...rest };
    if (style !== undefined) cleaned.style = cleanCss(style, inlineImages);
    const backgroundSource =
      background === undefined ? null : resolveSource(background, inlineImages);
    if (backgroundSource !== null) cleaned.background = backgroundSource;
    return cleaned;
  };
  const sanitized = sanitizeHtml(asBrowserBuildsIt(html), {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      "*": SHARED_ATTRIBUTES,
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt"],
      link: ["rel", "href", "type", "media"],
      font: ["face", "size"],
      ol: ["start", "type"],
      li: ["value"],
      table: ["background"],
      td: ["background"],
      th: ["background"],
    },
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
