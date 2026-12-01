import { Tokenizer } from "htmlparser2";

export interface StartTag {
  readonly name: string;
  /** Each attribute once, the first written winning, as a browser reads them. */
  readonly attributes: ReadonlyMap<string, string>;
  readonly selfClosing: boolean;
  /**
   * In a page, whether the tag lies inside inline SVG or MathML, where it is not an element of the
   * page itself. Always false for XML.
   */
  readonly inForeignContent: boolean;
}

const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();
const FOREIGN_ROOTS = new Set(["svg", "math"]);
/** Inline SVG and MathML nested deeper than this are not followed further. */
const MAX_FOREIGN_DEPTH = 64;
/** Page elements that end inline SVG or MathML when they appear inside it, as browsers read it. */
const FOREIGN_BREAKOUTS = new Set([
  "b",
  "big",
  "blockquote",
  "body",
  "br",
  "center",
  "code",
  "dd",
  "div",
  "dl",
  "dt",
  "em",
  "embed",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "head",
  "hr",
  "i",
  "img",
  "li",
  "listing",
  "menu",
  "meta",
  "nobr",
  "ol",
  "p",
  "pre",
  "ruby",
  "s",
  "small",
  "span",
  "strong",
  "strike",
  "sub",
  "sup",
  "table",
  "tt",
  "u",
  "ul",
  "var",
]);
const FONT_BREAKOUT_ATTRIBUTES = ["color", "face", "size"];

export interface MarkupHandlers {
  readonly startTag: (tag: StartTag) => void;
  readonly endTag?: (name: string) => void;
  readonly text?: (text: string) => void;
}

/**
 * Reads markup once with htmlparser2's tokenizer, in time proportional to its length: tags,
 * attributes and text in order, with entities decoded, and no element tree, so nesting costs
 * nothing. Comments, declarations and processing instructions are skipped, and the contents of
 * script, style and the other raw-text elements are text, never tags. In a page, inline SVG and
 * MathML are followed with a short stack of their open roots rather than a tree: inside them
 * nothing is raw text, as in a browser, closing one closes those opened inside it, and their tags
 * are marked as foreign.
 */
export function readMarkup(
  markup: string,
  handlers: MarkupHandlers,
  options: { readonly xml: boolean },
): void {
  let tagName = "";
  let attributes: Map<string, string> | null = null;
  let attributeName = "";
  let attributeValue = "";
  let pendingText = "";
  const openForeignRoots: Array<string> = [];
  const isBreakout = (name: string) =>
    FOREIGN_BREAKOUTS.has(name) ||
    (name === "font" && FONT_BREAKOUT_ATTRIBUTES.some((attribute) => attributes?.has(attribute)));
  const followForeignContent = (endIndex: number): boolean => {
    if (options.xml) return false;
    const name = tagName.toLowerCase();
    if (openForeignRoots.length > 0 && isBreakout(name)) openForeignRoots.length = 0;
    const inForeignContent = openForeignRoots.length > 0;
    const writtenSelfClosed = markup[endIndex - 1] === "/";
    const canNest = openForeignRoots.length < MAX_FOREIGN_DEPTH;
    if (FOREIGN_ROOTS.has(name) && !writtenSelfClosed && canNest) openForeignRoots.push(name);
    return inForeignContent;
  };
  const flushText = () => {
    if (pendingText !== "") handlers.text?.(pendingText);
    pendingText = "";
  };
  const emitStartTag = (selfClosing: boolean, endIndex: number) => {
    const inForeignContent = followForeignContent(endIndex);
    handlers.startTag({
      name: tagName,
      attributes: attributes ?? NO_ATTRIBUTES,
      selfClosing,
      inForeignContent,
    });
    attributes = null;
  };
  const tokenizer = new Tokenizer(
    { xmlMode: options.xml, decodeEntities: true },
    {
      onopentagname(start, endIndex) {
        flushText();
        tagName = markup.slice(start, endIndex);
      },
      onattribname(start, endIndex) {
        attributeName = markup.slice(start, endIndex);
        attributeValue = "";
      },
      onattribdata(start, endIndex) {
        attributeValue += markup.slice(start, endIndex);
      },
      onattribentity(codepoint) {
        attributeValue += String.fromCodePoint(codepoint);
      },
      onattribend() {
        attributes ??= new Map();
        if (!attributes.has(attributeName)) attributes.set(attributeName, attributeValue);
      },
      onopentagend(endIndex) {
        emitStartTag(false, endIndex);
      },
      onselfclosingtag(endIndex) {
        emitStartTag(true, endIndex);
      },
      onclosetag(start, endIndex) {
        flushText();
        const name = markup.slice(start, endIndex);
        const closing = name.toLowerCase();
        const open = options.xml ? -1 : openForeignRoots.lastIndexOf(closing);
        if (open !== -1) openForeignRoots.length = open;
        handlers.endTag?.(name);
      },
      ontext(start, endIndex) {
        pendingText += markup.slice(start, endIndex);
      },
      ontextentity(codepoint) {
        pendingText += String.fromCodePoint(codepoint);
      },
      oncdata(start, endIndex, endOffset) {
        pendingText += markup.slice(start, endIndex - endOffset);
      },
      oncomment() {},
      ondeclaration() {},
      onprocessinginstruction() {},
      onend() {
        flushText();
      },
      isInForeignContext() {
        return openForeignRoots.length > 0;
      },
    },
  );
  tokenizer.write(markup);
  tokenizer.end();
}
