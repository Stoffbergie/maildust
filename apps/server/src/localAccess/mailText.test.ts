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
