import type { RemoteImages } from "@mailbridge/contracts";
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
  /** Keeps `http` and `https` image sources instead of removing them. */
  readonly allowRemoteImages: boolean;
}

export interface SanitizedHtml {
  readonly html: string;
  readonly remoteImages: RemoteImages;
}

const REMOTE_SOURCE = /^https?:\/\//i;

function contentIdOf(url: string): string | null {
  const match = /^cid:(.+)$/i.exec(url.trim());
  if (match === null) return null;
  return (match[1] ?? "").replace(/^<|>$/g, "");
}

interface ImageSources {
  readonly resolve: (source: string) => string | null;
  readonly outcome: () => RemoteImages;
}

/** Decides each image source and remembers whether a remote one was seen. */
function makeImageSources(options: SanitizeOptions): ImageSources {
  let sawRemote = false;
  return {
    resolve: (source) => {
      const trimmed = source.trim();
      const contentId = contentIdOf(trimmed);
      if (contentId !== null) return options.inlineImages.get(contentId) ?? null;
      if (/^data:image\//i.test(trimmed)) return trimmed;
      if (!REMOTE_SOURCE.test(trimmed)) return null;
      sawRemote = true;
      return options.allowRemoteImages ? trimmed : null;
    },
    outcome: () => {
      if (!sawRemote) return "none";
      return options.allowRemoteImages ? "allowed" : "blocked";
    },
  };
}

/**
 * Removes everything in CSS that could load from the network or run code: `@import`, remote
 * `url()` unless remote images are allowed, `image-set()`, legacy `expression()` and bindings.
 * Escapes are dropped first so a disguised `url(` cannot slip past.
 */
function cleanCss(css: string, sources: ImageSources): string {
  return css
    .replace(/\\[0-9a-f]{1,6}\s?|\\./gi, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/@font-face\s*\{[^}]*\}/gi, "")
    .replace(/(?:-webkit-)?image-set\([^)]*\)/gi, "none")
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote, url: string) => {
      const source = sources.resolve(url);
      return source === null ? "none" : `url("${source.replace(/["\\\n]/g, "")}")`;
    })
    .replace(/expression\s*\(/gi, "(")
    .replace(/(?:-moz-binding|behavior)\s*:[^;"}]*/gi, "");
}

/**
 * Sanitises a message's HTML for display: no scripts, no event handlers, and no remote loads
 * except images when `allowRemoteImages` is set. Images referenced by content id are inlined
 * from the message itself.
 */
export function sanitizeMessageHtml(html: string, options: SanitizeOptions): SanitizedHtml {
  const sources = makeImageSources(options);
  const cleanStyle = (attributes: sanitizeHtml.Attributes) => {
    const { style, background, ...rest } = attributes;
    const cleaned: sanitizeHtml.Attributes = { ...rest };
    if (style !== undefined) cleaned.style = cleanCss(style, sources);
    const backgroundSource = background === undefined ? null : sources.resolve(background);
    if (backgroundSource !== null) cleaned.background = backgroundSource;
    return cleaned;
  };
  const imageSchemes = options.allowRemoteImages ? ["data", "http", "https"] : ["data"];
  const sanitized = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      "*": SHARED_ATTRIBUTES,
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt"],
      font: ["face", "size"],
      ol: ["start", "type"],
      li: ["value"],
      table: ["background"],
      td: ["background"],
      th: ["background"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: imageSchemes },
    allowProtocolRelative: false,
    allowVulnerableTags: true,
    transformTags: {
      "*": (tagName, attributes) => ({ tagName, attribs: cleanStyle(attributes) }),
      a: (tagName, attributes) => ({
        tagName,
        attribs: { ...cleanStyle(attributes), rel: "noopener noreferrer" },
      }),
      img: (tagName, attributes) => {
        const { src, ...rest } = cleanStyle(attributes);
        const source = src === undefined ? null : sources.resolve(src);
        return { tagName, attribs: source === null ? rest : { ...rest, src: source } };
      },
    },
  });
  const withCleanStyles = sanitized.replace(
    /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_match, open: string, css: string, close: string) =>
      `${open}${cleanCss(css, sources)}${close}`,
  );
  return { html: withCleanStyles, remoteImages: sources.outcome() };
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
