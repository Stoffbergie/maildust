import { type DefaultTreeAdapterMap, parse, serialize } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
type ChildNode = DefaultTreeAdapterMap["childNode"];
type TextNode = DefaultTreeAdapterMap["textNode"];

/**
 * The most markup a message's HTML may have, in tags, to be shown as HTML. Repairing and
 * sanitising run on the server's one thread, and sanitising slows sharply with deep nesting, so
 * these bounds keep the worst message to a short pause: 150 ms for the worst misnesting at the
 * bound, about 10 ms for real mail that size. Real mail stays inside them: 21,000 tags and 85
 * levels at most. A message past them is shown as its text.
 */
const MAX_TAGS = 40_000;
/** The most characters: long attributes, such as pictures carried inline, are cheap to parse. */
const MAX_CHARACTERS = 4_000_000;
/** The deepest nesting, in elements, once the message is parsed as a browser would. */
const MAX_DEPTH = 400;
/**
 * Elements a frame never shows the content of, or the sanitiser hides, whose content the
 * sanitiser's own parser would read as markup where a browser reads text: taken out, so the two
 * parsers cannot disagree about where they end.
 */
const UNSHOWN_ELEMENTS = new Set([
  "script",
  "title",
  "textarea",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "template",
]);
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
/** Elements whose first newline the HTML parser drops, so serialising must write one more. */
const LEADING_NEWLINE_ELEMENTS = new Set(["pre", "textarea", "listing"]);

function tagCount(html: string): number {
  let count = 0;
  for (let index = html.indexOf("<"); index !== -1; index = html.indexOf("<", index + 1)) {
    count += 1;
  }
  return count;
}

function isParent(node: Node): node is ParentNode & Node {
  return "childNodes" in node;
}

function childElement(node: ParentNode, name: string): Element | undefined {
  return node.childNodes.find(
    (child): child is Element => "tagName" in child && child.tagName === name,
  );
}

/**
 * Takes out what no frame shows and the sanitiser's parser would read differently: the unshown
 * elements above, and SVG and MathML, whose rules for where an element ends differ from HTML's
 * and which become the text they show.
 * `plaintext`, whose text a browser shows, becomes a `pre`, written with its text escaped.
 */
function keepOnlyWhatBothParsersRead(root: ParentNode): number {
  let deepest = 0;
  const waiting: Array<readonly [ParentNode, number]> = [[root, 0]];
  for (let entry = waiting.pop(); entry !== undefined; entry = waiting.pop()) {
    const [parent, depth] = entry;
    deepest = Math.max(deepest, depth);
    parent.childNodes = parent.childNodes.flatMap((child): Array<ChildNode> => {
      if (!("tagName" in child)) return [child];
      if (child.namespaceURI !== HTML_NAMESPACE) return [textNode(shownText(child), parent)];
      return UNSHOWN_ELEMENTS.has(child.tagName) ? [] : [child];
    });
    for (const child of parent.childNodes) {
      if ("tagName" in child && child.tagName === "plaintext") {
        child.tagName = "pre";
        child.nodeName = "pre";
      }
      if (isParent(child)) waiting.push([child, depth + 1]);
    }
  }
  return deepest;
}

/** Whether a browser shows the text inside an element: not inside an HTML or SVG style or script. */
function showsItsText(element: Element): boolean {
  if (element.namespaceURI === HTML_NAMESPACE) {
    return element.tagName !== "style" && !UNSHOWN_ELEMENTS.has(element.tagName);
  }
  if (element.namespaceURI === SVG_NAMESPACE) {
    return element.tagName !== "style" && element.tagName !== "script";
  }
  return true;
}

/** The text a browser shows of a subtree. */
function shownText(node: Node): string {
  if (node.nodeName === "#text" && "value" in node) return node.value;
  if (!isParent(node)) return "";
  if ("tagName" in node && !showsItsText(node)) return "";
  return node.childNodes.map(shownText).join("");
}

function textNode(value: string, parentNode: ParentNode): TextNode {
  return { nodeName: "#text", value, parentNode };
}

/**
 * Writes back the newline each `pre`, `textarea` and `listing` loses on every parse: the parser
 * drops one leading newline, so text that began with one more needs it written again to keep it.
 */
function keepLeadingNewlines(root: ParentNode) {
  const waiting: Array<ParentNode> = [root];
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    if ("tagName" in node && LEADING_NEWLINE_ELEMENTS.has(node.tagName)) {
      const first = node.childNodes[0];
      if (first !== undefined && first.nodeName === "#text" && "value" in first) {
        if (first.value.startsWith("\n")) first.value = `\n${first.value}`;
      }
    }
    for (const child of node.childNodes) {
      if (isParent(child)) waiting.push(child);
    }
    if ("content" in node) waiting.push(node.content);
  }
}

/**
 * The message's HTML as a browser builds it. Mail is often malformed, such as closing a cell
 * that is not open, and a browser repairs it by the HTML standard's rules; the sanitiser's own
 * parser repairs it differently and can move part of a design out of the table that holds it.
 * Parsing by the standard first gives the sanitiser well-formed markup with the browser's tree.
 * It is parsed as the reader's frame shows every message: in standards mode, since the parser
 * ignores any doctype after the first, and with scripts off. A message whose parsed body has a
 * start tag or attributes of its own keeps them; one that is only a fragment comes back without
 * the page the parser puts around it. Null when the message is past the bounds above, to be
 * shown as its text instead.
 */
export function repairedHtml(html: string): string | null {
  if (html.length > MAX_CHARACTERS || tagCount(html) > MAX_TAGS) return null;
  const document = parse(`<!DOCTYPE html>${html}`, {
    scriptingEnabled: false,
    sourceCodeLocationInfo: true,
  });
  if (keepOnlyWhatBothParsersRead(document) > MAX_DEPTH) return null;
  keepLeadingNewlines(document);
  const root = childElement(document, "html");
  const body = root === undefined ? undefined : childElement(root, "body");
  if (root === undefined || body === undefined) return serialize(document);
  const hasItsOwnBody = body.sourceCodeLocation?.startTag != null || body.attrs.length > 0;
  if (hasItsOwnBody) return serialize(document);
  return root.childNodes.map((part) => (isParent(part) ? serialize(part) : "")).join("");
}
