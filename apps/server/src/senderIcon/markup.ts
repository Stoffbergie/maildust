import { Tokenizer } from "htmlparser2";

export interface StartTag {
  readonly name: string;
  /** Each attribute once, the first written winning, as a browser reads them. */
  readonly attributes: ReadonlyMap<string, string>;
  readonly selfClosing: boolean;
}

const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

export interface MarkupHandlers {
  readonly startTag: (tag: StartTag) => void;
  readonly endTag?: (name: string) => void;
  readonly text?: (text: string) => void;
}

/**
 * Reads markup once with htmlparser2's tokenizer, in time proportional to its length: tags,
 * attributes and text in order, with entities decoded, and no element tree, so nesting costs
 * nothing. Comments, declarations and processing instructions are skipped, and the contents of
 * script, style and the other raw-text elements are text, never tags.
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
  const flushText = () => {
    if (pendingText !== "") handlers.text?.(pendingText);
    pendingText = "";
  };
  const emitStartTag = (selfClosing: boolean) => {
    handlers.startTag({ name: tagName, attributes: attributes ?? NO_ATTRIBUTES, selfClosing });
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
      onopentagend() {
        emitStartTag(false);
      },
      onselfclosingtag() {
        emitStartTag(true);
      },
      onclosetag(start, endIndex) {
        flushText();
        handlers.endTag?.(markup.slice(start, endIndex));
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
    },
  );
  tokenizer.write(markup);
  tokenizer.end();
}
