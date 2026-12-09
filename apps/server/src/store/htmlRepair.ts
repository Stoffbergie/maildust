import { type DefaultTreeAdapterMap, parse } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
type ChildNode = DefaultTreeAdapterMap["childNode"];
type TextNode = DefaultTreeAdapterMap["textNode"];

/**
 * The most markup a message's HTML may have, in tags, to be shown as HTML. Parsing and
 * sanitising run on the server's one thread, so these bounds keep even adversarial markup within a
 * short pause while comfortably covering real mail (at most ~21,000 tags and 85 levels). A message
 * past them is shown as its text.
 */
const MAX_TAGS = 40_000;
/** The most characters: long attributes, such as pictures carried inline, are cheap to parse. */
const MAX_CHARACTERS = 4_000_000;
/** The deepest nesting, in elements, once the message is parsed as a browser would. */
const MAX_DEPTH = 400;
/** Elements whose contents are never shown in a message frame, stripped before sanitising. */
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
 * Removes elements no frame shows and collapses non-HTML namespaces (SVG, MathML) to the text a
 * browser would show. `plaintext` becomes a `pre` so its text serialises escaped. Returns the
 * deepest element depth seen.
 */
function stripUnshownElements(root: ParentNode): number {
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

export interface RepairedDocument {
  readonly document: DefaultTreeAdapterMap["document"];
  readonly hasItsOwnBody: boolean;
}

/**
 * Parses and repairs a message's HTML with the HTML standard parser (scripts off), enforcing
 * size, tag-count, and nesting bounds and stripping non-HTML namespaces and unshown raw-text
 * elements. Returns null when the input exceeds the bounds.
 */
export function parseRepairedDocument(html: string): RepairedDocument | null {
  if (html.length > MAX_CHARACTERS || tagCount(html) > MAX_TAGS) return null;
  const document = parse(`<!DOCTYPE html>${html}`, {
    scriptingEnabled: false,
    sourceCodeLocationInfo: true,
  });
  if (stripUnshownElements(document) > MAX_DEPTH) return null;
  keepLeadingNewlines(document);
  const root = childElement(document, "html");
  const body = root === undefined ? undefined : childElement(root, "body");
  const hasItsOwnBody =
    body !== undefined && (body.sourceCodeLocation?.startTag != null || body.attrs.length > 0);
  return { document, hasItsOwnBody };
}
