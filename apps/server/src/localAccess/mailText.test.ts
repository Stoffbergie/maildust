import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { mailText } from "./mailText.ts";

describe("mailText", () => {
  it("separates adjacent table cells with pipes and keeps rows on consecutive lines", () => {
    const html = `
      <p>Your balance is overdue:</p>
      <table>
        <tr>
          <th>Invoice number</th>
          <th>Amount due</th>
        </tr>
        <tr>
          <td><a href="https://api.eu.getlago.com/documents/abc/BLA-DFA1-202612-125761.pdf">BLA-DFA1-202612-125761</a></td>
          <td>$3.46</td>
        </tr>
      </table>
      <p>Thanks</p>
    `;
    expect(mailText({ html, text: null }, false)).toBe(
      [
        "Your balance is overdue:",
        "",
        "Invoice number | Amount due",
        "BLA-DFA1-202612-125761 <https://api.eu.getlago.com/documents/abc/BLA-DFA1-202612-125761.pdf> | $3.46",
        "",
        "Thanks",
      ].join("\n"),
    );
  });

  it("handles block elements inside cells without splitting rows", () => {
    const html = `
      <table>
        <tr>
          <td><p>Subtotal</p></td>
          <td><div>$12.00</div></td>
        </tr>
        <tr>
          <td><p>Tax</p></td>
          <td><p>$1.20</p></td>
        </tr>
      </table>
    `;
    expect(mailText({ html, text: null }, false)).toBe("Subtotal | $12.00\nTax | $1.20");
  });

  it("ignores empty spacer cells and nested layout wrapper tables", () => {
    const html = `
      <table role="presentation">
        <tr>
          <td width="20">&nbsp;</td>
          <td>
            <table>
              <tr><td>Item</td><td>Price</td></tr>
              <tr><td>Hosting</td><td>$25.00</td></tr>
            </table>
          </td>
          <td width="20"></td>
        </tr>
      </table>
    `;
    expect(mailText({ html, text: null }, false)).toBe("Item | Price\nHosting | $25.00");
  });

  it("handles unclosed td and tr tags cleanly", () => {
    const html = "<table><tr><td>One<td>Two<tr><td>Three<td>Four</table>";
    expect(mailText({ html, text: null }, false)).toBe("One | Two\nThree | Four");
  });

  it("keeps forwarded content when the entire message is quoted", () => {
    const html =
      '<blockquote type="cite"><div>The water will be off on Thursday.</div></blockquote>';
    expect(mailText({ html, text: null }, false)).toBe("The water will be off on Thursday.");

    const applePlain =
      "Begin forwarded message:\n\nFrom: Bob <bob@example.com>\nSubject: Water\nDate: 10 Dec 2026\n\nThe water will be off on Thursday.";
    expect(mailText({ html: null, text: applePlain }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const gmailPlain =
      "---------- Forwarded message ---------\nFrom: Bob <bob@example.com>\nDate: 10 Dec 2026\n\nThe water will be off on Thursday.";
    expect(mailText({ html: null, text: gmailPlain }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const htmlMarkerOutside =
      '<div>Begin forwarded message:</div><blockquote type="cite"><div>The water will be off on Thursday.</div></blockquote>';
    expect(mailText({ html: htmlMarkerOutside, text: null }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const appleWithNote =
      "FYI\n\nBegin forwarded message:\n\nFrom: Bob <bob@example.com>\nSubject: Water\nDate: 10 Dec 2026\n\nThe water will be off on Thursday.";
    expect(mailText({ html: null, text: appleWithNote }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const gmailWithNote =
      "FYI see below\n\n---------- Forwarded message ---------\nFrom: Bob <bob@example.com>\nDate: 10 Dec 2026\n\nThe water will be off on Thursday.";
    expect(mailText({ html: null, text: gmailWithNote }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const htmlNoteMarkerOutside =
      '<div>FYI</div><div>Begin forwarded message:</div><blockquote type="cite"><div>The water will be off on Thursday.</div></blockquote>';
    expect(mailText({ html: htmlNoteMarkerOutside, text: null }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const gmailHtmlWithNote =
      '<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Bob &lt;bob@example.com&gt;</div><div>The water will be off on Thursday.</div></div>';
    expect(mailText({ html: gmailHtmlWithNote, text: null }, false)).toContain(
      "The water will be off on Thursday.",
    );

    const ordinaryReply =
      '<div>Thanks!</div><div class="gmail_quote"><div>On Tue, Bob wrote:</div><blockquote>FYI<br>---------- Forwarded message ---------<br>Secret earlier thread</blockquote></div>';
    expect(mailText({ html: ordinaryReply, text: null }, false)).toBe("Thanks!");
  });

  it("falls back to plain text when html is empty and preserves quoted forwards and inline replies", () => {
    const quotedForward =
      "\n> The meter will be read on Friday morning.\n> Please leave the gate open.";
    expect(mailText({ html: "", text: quotedForward }, false)).toContain(
      "The meter will be read on Friday morning.",
    );
    expect(mailText({ html: "", text: quotedForward }, true)).toContain(
      "Please leave the gate open.",
    );
    expect(mailText({ html: "<div></div>", text: quotedForward }, false)).toContain(
      "The meter will be read on Friday morning.",
    );

    const inlineReply =
      "Answers below.\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint the hallway?\n> Any colour?\n\nYes, any colour you like, as long as it goes back to white when you move out.\n\nLena";
    expect(mailText({ html: "", text: inlineReply }, false)).toContain(
      "Yes, any colour you like, as long as it goes back to white when you move out.",
    );
    expect(mailText({ html: "", text: inlineReply }, true)).toContain("Can I paint the hallway?");

    const topPostReply =
      "Thanks!\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint the hallway?\n> Any colour?\n\n--\nAlex";
    expect(mailText({ html: "", text: topPostReply }, false)).toBe("Thanks!");

    const listFooterReply =
      "Thanks!\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint?\n\n_______________________________________________\nhouse mailing list";
    expect(mailText({ html: "", text: listFooterReply }, false)).toBe("Thanks!");

    const hardWrappedQuote =
      "Thanks!\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint the hallway this weekend or\nshould I wait?\n> Any colour?";
    expect(mailText({ html: "", text: hardWrappedQuote }, false)).toBe("Thanks!");

    const mobileTrailerReply =
      "Thanks!\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint?\n\nSent from my iPhone";
    expect(mailText({ html: "", text: mobileTrailerReply }, false)).toBe("Thanks!");
  });

  it("keeps every non-empty cell separated in arbitrary tables", () => {
    const cellWord = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
    const rowArb = fc.array(cellWord, { minLength: 1, maxLength: 5 });
    const tableArb = fc.array(rowArb, { minLength: 1, maxLength: 6 });

    fc.assert(
      fc.property(tableArb, (rows) => {
        const html =
          "<table>" +
          rows
            .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
            .join("") +
          "</table>";
        const expected = rows.map((cells) => cells.join(" | ")).join("\n");
        expect(mailText({ html, text: null }, false)).toBe(expected);
      }),
    );
  });
});
