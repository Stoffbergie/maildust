import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { rowSnippet, snippetText } from "./snippet.ts";

const HIDDEN = [
  0x00ad, 0x061c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067,
  0x2068, 0x2069, 0xfeff,
].map((code) => String.fromCodePoint(code));
const HIDDEN_PATTERN = new RegExp(`[${HIDDEN.join("")}]`);
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const piece = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 12 }),
  fc.constantFrom(...HIDDEN),
  fc.constantFrom(
    "Hi Anna,",
    String.fromCodePoint(0x200d),
    String.fromCodePoint(0x0301),
    "**bold**",
    "<!-- x -->",
    "[image: logo]",
    "View in browser",
    "https://x.example/a",
    "----",
    "\n",
    "😀",
    ["👩", "👩", "👧"].join(String.fromCodePoint(0x200d)),
  ),
);
const text = fc.array(piece, { maxLength: 12 }).map((parts) => parts.join(" "));

describe("snippets", () => {
  it("show no hidden or direction characters and never a broken character", () => {
    fc.assert(
      fc.property(text, fc.string({ maxLength: 20 }), (body, subject) => {
        for (const snippet of [snippetText(body), rowSnippet(body, subject)]) {
          expect(snippet).not.toMatch(HIDDEN_PATTERN);
          expect(snippet).not.toMatch(LONE_SURROGATE);
        }
      }),
    );
  });
});
