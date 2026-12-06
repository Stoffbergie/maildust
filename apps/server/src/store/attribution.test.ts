import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { sanitizeMessageHtml } from "./messageHtml.ts";

const NO_IMAGES = { inlineImages: new Map<string, string>() };

function escaped(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const name = fc
  .array(fc.constantFrom("Ann", "O'Neil", "Smith & Co", "Zoë", "Jean-Luc", '"Bo"'), {
    minLength: 1,
    maxLength: 3,
  })
  .map((words) => words.join(" "));
const time = fc.constantFrom("4:35 PM", "4:35 PM", "16:35", "at 9:05 AM");

describe("old Maildust attributions", () => {
  it("fold with their quote whatever the name holds", () => {
    fc.assert(
      fc.property(name, time, (sender, clock) => {
        const line = escaped(`On Tue, Dec 1, 2026, ${clock}, ${sender} <a@b.com> wrote:`);
        const html = `<div>${line}</div><blockquote type="cite"><div>earlier</div></blockquote>`;
        expect(sanitizeMessageHtml(html, NO_IMAGES)).toContain('class="moz-cite-prefix"');
      }),
    );
  });

  it("leave any other line before a quote as the sender wrote it", () => {
    fc.assert(
      fc.property(
        name,
        fc.constantFrom(
          (sender: string) => `Thanks, ${sender}`,
          (sender: string) => `On Tuesday ${sender} wrote:`,
          (sender: string) => `On 1 Dec 2026 at 16:35, ${sender} <a@b.com> wrote:`,
          (sender: string) => `On 2026-12-01 16:35, ${sender} <a@b.com> wrote:`,
          (sender: string) => `On Tue, Dec 1, 2026 at 4:35 PM ${sender} a@b.com wrote:`,
        ),
        (sender, lineFor) => {
          const html = `<div>${escaped(lineFor(sender))}</div><blockquote type="cite">q</blockquote>`;
          expect(sanitizeMessageHtml(html, NO_IMAGES)).not.toContain("moz-cite-prefix");
        },
      ),
    );
  });
});
