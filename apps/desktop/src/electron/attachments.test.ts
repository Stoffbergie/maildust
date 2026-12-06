import fc from "fast-check";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

const { safeFileName } = await import("./attachments.ts");

const MAX_FILE_NAME_BYTES = 255;

function byteLength(text: string) {
  return Buffer.byteLength(text, "utf8");
}

const stem = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 40 }),
      fc.constantFrom("\u202e", "\u2066", "\u0007", "é", "日本", "😀"),
    ),
    { maxLength: 40 },
  )
  .map((parts) => `a${parts.join("")}`)
  .filter((text) => !/[/\\]/.test(text));
const extension = fc.stringMatching(/^\.[a-z0-9]{1,40}$/);

describe("safeFileName", () => {
  it("fits its bytes, keeps the extension that fits, and hides nothing", () => {
    fc.assert(
      fc.property(stem, extension, fc.integer({ min: 0, max: 20 }), (name, ending, reserved) => {
        const saved = safeFileName(`${name}${ending}`, reserved);
        expect(byteLength(saved)).toBeLessThanOrEqual(MAX_FILE_NAME_BYTES - reserved);
        expect(saved).not.toMatch(new RegExp("[/:\\u0000-\\u001f\\u202a-\\u202e\\u2066-\\u2069]"));
        expect(saved).not.toMatch(/^[\s.]/);
        expect(saved.endsWith(ending)).toBe(true);
      }),
    );
  });

  it("never splits a character", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", minLength: 200, maxLength: 400 }), (name) => {
        const saved = safeFileName(name);
        expect(saved).not.toMatch(
          /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/,
        );
      }),
    );
  });
});
