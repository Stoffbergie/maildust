import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { decodeEncodedWords, headerDisplayText } from "./encodedWords.ts";

const HIDDEN_OR_SPACE = new RegExp(
  "[\\u0000-\\u0020\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]",
  "u",
);

const shownText = fc
  .string({ unit: "grapheme", minLength: 1, maxLength: 40 })
  .filter((text) => !HIDDEN_OR_SPACE.test(text) && !/\s/u.test(text) && !text.includes("=?"));

function base64Word(bytes: Uint8Array): string {
  return `=?UTF-8?B?${Buffer.from(bytes).toString("base64")}?=`;
}

function quotedPrintableWord(bytes: Uint8Array): string {
  const data = Array.from(bytes, (byte) => `=${byte.toString(16).toUpperCase().padStart(2, "0")}`);
  return `=?utf-8?q?${data.join("")}?=`;
}

const encodedHeader = fc
  .tuple(
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 30 }),
    fc.array(fc.nat(), { maxLength: 6 }),
    fc.array(fc.constantFrom("b", "q"), { minLength: 7, maxLength: 7 }),
    fc.array(fc.constantFrom(" ", "\r\n ", "\n\t", "  "), { minLength: 7, maxLength: 7 }),
  )
  .map(([text, cutSeeds, encodings, separators]) => {
    const bytes = new TextEncoder().encode(text);
    const cuts = [...new Set(cutSeeds.map((seed) => seed % bytes.length))]
      .filter((cut) => cut > 0)
      .sort((left, right) => left - right);
    const edges = [0, ...cuts, bytes.length];
    const words = edges.slice(1).map((end, index) => {
      const chunk = bytes.slice(edges[index], end);
      return encodings[index] === "b" ? base64Word(chunk) : quotedPrintableWord(chunk);
    });
    const header = words
      .map((word, index) => (index === 0 ? word : `${separators[index]}${word}`))
      .join("");
    return { text, header };
  });

describe("decodeEncodedWords", () => {
  it("gives back the text however its bytes are split across words", () => {
    fc.assert(
      fc.property(encodedHeader, ({ text, header }) => {
        expect(decodeEncodedWords(header)).toBe(text);
      }),
    );
  });

  it("leaves text without encoded words exactly as it is", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: "grapheme" }).filter((text) => !text.includes("=?")),
        (text) => {
          expect(decodeEncodedWords(text)).toBe(text);
        },
      ),
    );
  });

  it("never throws on any header", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("=?", "?=", "?b?", "?q?", "utf-8", "x", "==", "=4", "_", " "), {
          maxLength: 20,
        }),
        (parts) => {
          decodeEncodedWords(parts.join(""));
        },
      ),
    );
  });
});

describe("headerDisplayText", () => {
  it("keeps every shown character of a name in order", () => {
    fc.assert(
      fc.property(fc.array(shownText, { minLength: 1, maxLength: 4 }), (words) => {
        expect(headerDisplayText(words.join(" "))).toBe(words.join(" "));
      }),
    );
  });

  it("removes direction overrides wherever they are", () => {
    fc.assert(
      fc.property(
        shownText,
        fc.constantFrom(
          ...[0x202e, 0x2066, 0x200f, 0x0007].map((code) => String.fromCodePoint(code)),
        ),
        fc.nat(40),
        (text, control, at) => {
          const position = at % (text.length + 1);
          const disguised = `${text.slice(0, position)}${control}${text.slice(position)}`;
          expect(headerDisplayText(disguised)).not.toContain(control);
        },
      ),
    );
  });
});
