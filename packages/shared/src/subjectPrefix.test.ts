import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { baseSubject, prefixedSubject } from "./subjectPrefix.ts";

const subjectWord = fc.oneof(
  fc.constantFrom(
    "Re:",
    "RE:",
    "Fwd:",
    "FW:",
    "AW:",
    "Re[2]:",
    "[team]",
    "[EXT]",
    "[External]",
    "Lunch",
    "plans",
    "Q3",
  ),
  fc
    .string({ unit: "grapheme", minLength: 1, maxLength: 8 })
    .filter((word) => !word.includes("[") && !word.includes("]")),
);
const subject = fc.array(subjectWord, { maxLength: 6 }).map((words) => words.join(" "));
const kind = fc.constantFrom("reply" as const, "forward" as const);

describe("prefixedSubject", () => {
  it("never chains a prefix: answering an answer gives the same subject", () => {
    fc.assert(
      fc.property(subject, kind, (text, prefixKind) => {
        const once = prefixedSubject(text, prefixKind);
        expect(prefixedSubject(once, prefixKind)).toBe(once);
      }),
    );
  });

  it("reads a subject behind repeated gateway banners the same as behind one", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("[EXT]", "[External]", "[CAUTION]"),
        fc.integer({ min: 1, max: 3 }),
        fc.stringMatching(/^[A-Z][a-z]{1,8}$/),
        (banner, repeats, topic) => {
          const repeated = Array.from({ length: repeats }, () => banner).join(" ");
          expect(baseSubject(`Re: ${repeated} Re: ${topic}`)).toBe(topic);
        },
      ),
    );
  });

  it("keeps the base subject a conversation is grouped by", () => {
    fc.assert(
      fc.property(subject, kind, (text, prefixKind) => {
        expect(baseSubject(prefixedSubject(text, prefixKind))).toBe(baseSubject(text));
      }),
    );
  });
});
