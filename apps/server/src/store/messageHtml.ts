import { type DefaultTreeAdapterMap, serialize } from "parse5";

import { parseRepairedDocument } from "./htmlRepair.ts";

type Node = DefaultTreeAdapterMap["node"];
type ChildNode = DefaultTreeAdapterMap["childNode"];
type Element = DefaultTreeAdapterMap["element"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type TextNode = DefaultTreeAdapterMap["textNode"];
type Attribute = Element["attrs"][number];

const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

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

const ALLOWED_TAGS_SET = new Set(ALLOWED_TAGS);
const SHARED_ATTRIBUTES_SET = new Set(SHARED_ATTRIBUTES);
const TAG_ATTRIBUTES = new Map<string, ReadonlySet<string>>(
  Object.entries(ALLOWED_ATTRIBUTES)
    .filter(([tag]) => tag !== "*")
    .map(([tag, attrs]) => [tag, new Set(attrs)]),
);
const DROP_SUBTREE_TAGS = new Set(["option"]);
const LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const SHEET_SCHEMES = new Set(["http", "https"]);
const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):/i;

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
/** A line of plain text in a div just before a quote, where Maildust writes its attribution. */
const LINE_BEFORE_QUOTE = /<div>([^<>]*)<\/div>(?=<blockquote type="cite")/g;
/**
 * The attribution Maildust wrote before it marked the line itself: "On Tue, Dec 1, 2026, 4:35 PM,
 * Name <address> wrote:", with the date as the composer formats it, weekday, month, day, year and
 * time, and the address in angle brackets.
 */
const MAILDUST_ATTRIBUTION =
  /^On [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{4},? (?:at )?\d{1,2}:\d{2}(?:[ \u00a0\u202f]?[AP]M)?, [^<>]+ <[^\s<>@]+@[^\s<>]+> wrote:$/;
const MAX_ATTRIBUTION_LENGTH = 300;
/** The class mail clients give that line, so it folds away with the quote. */
const ATTRIBUTION_CLASS = "moz-cite-prefix";

function isMaildustAttribution(markup: string): boolean {
  if (markup.length > MAX_ATTRIBUTION_LENGTH) return false;
  return MAILDUST_ATTRIBUTION.test(decodeEntities(markup));
}

function asBrowserReadsUrl(address: string): string {
  return address.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+/, "");
}

function isSafeUrl(address: string, allowedSchemes: ReadonlySet<string>): boolean {
  const normalized = asBrowserReadsUrl(address);
  if (/^[/\\]{2}/.test(normalized)) return false;
  const scheme = SCHEME_PREFIX.exec(normalized)?.[1]?.toLowerCase();
  return scheme === undefined || allowedSchemes.has(scheme);
}

function contentIdOf(url: string): string | null {
  const match = /^cid:(.+)$/i.exec(url.trim());
  if (match === null) return null;
  return (match[1] ?? "").replace(/^<|>$/g, "");
}

/** A source an image, font or stylesheet may load from: the web, the message itself or data. */
function resolveSource(source: string, inlineImages: InlineImages): string | null {
  const normalized = asBrowserReadsUrl(source).trim();
  const contentId = contentIdOf(normalized);
  if (contentId !== null) return inlineImages.get(contentId) ?? null;
  if (/^data:/i.test(normalized)) return normalized;
  if (REMOTE_SOURCE.test(normalized)) return normalized;
  return null;
}

/**
 * Removes everything in CSS that could run code: legacy `expression()` and bindings, and any
 * `url()` or `@import` that is not the web, the message itself or data. Escapes are dropped first
 * so a disguised `url(` cannot slip past, and every `<` is escaped last so raw `<style>` text can
 * never close its own tag. Remote images, fonts and stylesheets stay.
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
    .replace(/(?:-moz-binding|behavior)\s*:[^;"}]*/gi, "")
    .replace(/<(?!!--)/g, "\\3c ");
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

function pageBlockAttrs(attrs: ReadonlyArray<Attribute>): Array<Attribute> {
  let bgcolor: string | undefined;
  let style: string | undefined;
  const rest: Array<Attribute> = [];
  for (const attr of attrs) {
    if (attr.name === "bgcolor") bgcolor = attr.value;
    else if (attr.name === "style") style = attr.value;
    else rest.push(attr);
  }
  const combined = `${bgcolor === undefined ? "" : `background-color:${bgcolor};`}${style ?? ""}`;
  if (combined !== "") rest.push({ name: "style", value: combined });
  return rest;
}

function sanitizeAttrs(
  tagName: string,
  attrs: ReadonlyArray<Attribute>,
  inlineImages: InlineImages,
): Array<Attribute> {
  const tagSpecific = TAG_ATTRIBUTES.get(tagName);
  const cleaned: Array<Attribute> = [];
  for (const attr of attrs) {
    const { name } = attr;
    if (!SHARED_ATTRIBUTES_SET.has(name) && !(tagSpecific?.has(name) ?? false)) continue;
    if (name === "style") {
      cleaned.push({ name: "style", value: cleanCss(attr.value, inlineImages) });
      continue;
    }
    if (name === "background") {
      const source = resolveSource(attr.value, inlineImages);
      if (source !== null) cleaned.push({ name: "background", value: source });
      continue;
    }
    if (tagName === "img" && name === "src") {
      const source = resolveSource(attr.value, inlineImages);
      if (source !== null) cleaned.push({ name: "src", value: source });
      continue;
    }
    if (tagName === "a" && name === "href") {
      if (isSafeUrl(attr.value, LINK_SCHEMES)) cleaned.push({ name: "href", value: attr.value });
      continue;
    }
    if (tagName === "link" && name === "href") {
      if (isSafeUrl(attr.value, SHEET_SCHEMES)) cleaned.push({ name: "href", value: attr.value });
      continue;
    }
    if (tagName === "a" && name === "rel") continue;
    cleaned.push({ name, value: attr.value });
  }
  if (tagName === "a") {
    cleaned.push({ name: "rel", value: "noopener noreferrer" });
  }
  return cleaned;
}

function isElement(node: Node): node is Element {
  return "tagName" in node;
}

function isTextNode(node: Node): node is TextNode {
  return node.nodeName === "#text" && "value" in node;
}

function sanitizeInto(
  nodes: ReadonlyArray<ChildNode>,
  parent: ParentNode,
  kept: Array<ChildNode>,
  hasItsOwnBody: boolean,
  inlineImages: InlineImages,
): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      node.parentNode = parent;
      kept.push(node);
      continue;
    }
    if (!isElement(node)) continue;
    if (node.namespaceURI !== HTML_NAMESPACE) continue;
    const tag = node.tagName;
    if (tag === "html" || tag === "head" || (tag === "body" && !hasItsOwnBody)) {
      sanitizeInto(node.childNodes, parent, kept, hasItsOwnBody, inlineImages);
      continue;
    }
    if (tag === "body") {
      node.tagName = "div";
      node.nodeName = "div";
      node.attrs = sanitizeAttrs("div", pageBlockAttrs(node.attrs), inlineImages);
      const children: Array<ChildNode> = [];
      sanitizeInto(node.childNodes, node, children, hasItsOwnBody, inlineImages);
      node.childNodes = children;
      node.parentNode = parent;
      kept.push(node);
      continue;
    }
    if (DROP_SUBTREE_TAGS.has(tag)) continue;
    if (!ALLOWED_TAGS_SET.has(tag)) {
      sanitizeInto(node.childNodes, parent, kept, hasItsOwnBody, inlineImages);
      continue;
    }
    if (tag === "link") {
      const rel = node.attrs.find((attr) => attr.name === "rel")?.value ?? "";
      if (rel.trim().toLowerCase() !== "stylesheet") continue;
      node.attrs = sanitizeAttrs("link", node.attrs, inlineImages);
      node.childNodes = [];
      node.parentNode = parent;
      kept.push(node);
      continue;
    }
    if (tag === "style") {
      const rawCss = node.childNodes
        .map((child) => (isTextNode(child) ? child.value : ""))
        .join("");
      const safeCss = cleanCss(rawCss, inlineImages);
      node.attrs = sanitizeAttrs("style", node.attrs, inlineImages);
      const textChild: TextNode = { nodeName: "#text", value: safeCss, parentNode: node };
      node.childNodes = safeCss === "" ? [] : [textChild];
      node.parentNode = parent;
      kept.push(node);
      continue;
    }
    node.attrs = sanitizeAttrs(tag, node.attrs, inlineImages);
    const children: Array<ChildNode> = [];
    sanitizeInto(node.childNodes, node, children, hasItsOwnBody, inlineImages);
    node.childNodes = children;
    node.parentNode = parent;
    kept.push(node);
  }
}

/**
 * Sanitises a message's HTML for display in a single parse5 pass: no scripts and no event
 * handlers. Remote images, fonts and stylesheets stay, so a message looks the way its sender made
 * it. Images referenced by content id are inlined from the message itself. The document's title is
 * not shown, and its body becomes a block that keeps the page's own colours. A quote keeps its
 * `type="cite"`, and the attribution an older Maildust reply wrote before one is marked the way
 * mail clients mark it, so both fold away.
 */
export function sanitizeMessageHtml(html: string, options: SanitizeOptions): string | null {
  const { inlineImages } = options;
  const withAttributionMarked = html.replace(LINE_BEFORE_QUOTE, (line, text: string) =>
    isMaildustAttribution(text) ? `<div class="${ATTRIBUTION_CLASS}">${text}</div>` : line,
  );
  const repaired = parseRepairedDocument(withAttributionMarked);
  if (repaired === null) return null;
  const fragment: DefaultTreeAdapterMap["documentFragment"] = {
    nodeName: "#document-fragment",
    childNodes: [],
  };
  sanitizeInto(
    repaired.document.childNodes,
    fragment,
    fragment.childNodes,
    repaired.hasItsOwnBody,
    inlineImages,
  );
  return serialize(fragment);
}

function characterFor(codePoint: number): string {
  const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
  if (codePoint > 0x10ffff || isSurrogate) return "\uFFFD";
  return String.fromCodePoint(codePoint);
}

export function decodeEntities(text: string): string {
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
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}
