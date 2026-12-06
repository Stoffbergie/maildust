import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { baseSubject, prefixedSubject } from "./subjectPrefix.ts";

const subjectWord = fc.oneof(
  fc.constantFrom("Re:", "RE:", "Fwd:", "FW:", "AW:", "Re[2]:", "[team]", "Lunch", "plans", "Q3"),
  fc
    .string({ unit: "grapheme", minLength: 1, maxLength: 8 })
    .filter((word) => !word.includes("[") && !word.includes("]")),
);
const subject = fc.array(subjectWord, { maxLength: 6 }).map((words) => words.join(" "));
const kind = fc.constantFrom("reply" as const, "forward" as const);

describe("prefixedSubject", () => {
  it("keeps the base subject a conversation is grouped by", () => {
    fc.assert(
      fc.property(subject, kind, (text, prefixKind) => {
        expect(baseSubject(prefixedSubject(text, prefixKind))).toBe(baseSubject(text));
      }),
    );
  });
});
