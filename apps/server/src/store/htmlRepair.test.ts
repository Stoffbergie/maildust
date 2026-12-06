import fc from "fast-check";
import { type DefaultTreeAdapterMap, parse, parseFragment } from "parse5";
import { describe, expect, it } from "vite-plus/test";

import { repairedHtml } from "./htmlRepair.ts";
import { sanitizeMessageHtml } from "./messageHtml.ts";

type Node = DefaultTreeAdapterMap["node"];

function textOf(node: Node): string {
  if (node.nodeName === "#text" && "value" in node) return node.value;
  if (!("childNodes" in node)) return "";
  return node.childNodes.map(textOf).join("");
}

function firstElement(node: Node, name: string): Node | undefined {
  if ("tagName" in node && node.tagName === name) return node;
  if (!("childNodes" in node)) return undefined;
  for (const child of node.childNodes) {
    const found = firstElement(child, name);
    if (found !== undefined) return found;
  }
  return undefined;
}

const preText = fc
  .array(fc.constantFrom("\n", "\n\n", " ", "code", "x = 1", "\t"), { maxLength: 6 })
  .map((parts) => parts.join(""));

const blockText = fc.stringMatching(/^[a-z ]{1,12}$/);

describe("repairedHtml", () => {
  it("keeps the text of preformatted blocks, leading blank lines included", () => {
    fc.assert(
      fc.property(preText, (text) => {
        const html = `<pre>${text}</pre>`;
        const before = firstElement(parseFragment(html), "pre");
        const after = firstElement(parseFragment(repairedHtml(html) ?? ""), "pre");
        expect(after && textOf(after)).toBe(before && textOf(before));
      }),
    );
  });

  it("keeps a fragment a fragment, with no page put around it", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom("p", "div", "span", "table", "b"), blockText), {
          minLength: 1,
          maxLength: 4,
        }),
        (parts) => {
          const html = parts.map(([tag, text]) => `<${tag}>${text}</${tag}>`).join("");
          const repaired = repairedHtml(html) ?? "";
          expect(repaired).not.toMatch(/<(html|head|body)[\s>]/);
        },
      ),
    );
  });

  it("keeps a body's own attributes when the message has a body", () => {
    fc.assert(
      fc.property(fc.constantFrom("dark", "mail", "x1"), blockText, (className, text) => {
        const repaired = repairedHtml(`<body class="${className}"><p>${text}</p></body>`) ?? "";
        const body = firstElement(parse(repaired), "body");
        expect(body !== undefined && "attrs" in body ? body.attrs : []).toEqual([
          { name: "class", value: className },
        ]);
      }),
    );
  });

  it("shows a message nested past the bound as text", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 401, max: 3000 }),
        fc.constantFrom("div", "b", "span", "blockquote"),
        (depth, tag) => {
          const html = `<${tag}>`.repeat(depth);
          expect(repairedHtml(html)).toBeNull();
          expect(sanitizeMessageHtml(html, { inlineImages: new Map() })).toBeNull();
        },
      ),
      { numRuns: 20 },
    );
  });
});
