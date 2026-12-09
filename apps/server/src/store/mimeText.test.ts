import { describe, expect, it } from "vite-plus/test";

import { extractSearchableText } from "./mimeText.ts";

const encode = (text: string) => Buffer.from(text, "utf8");

describe("extractSearchableText", () => {
  it("extracts plain text, quoted-printable UTF-8, and base64 bodies while skipping attachments", () => {
    const bigAttachment = Buffer.alloc(64 * 1024, 0x41).toString("base64");
    const rfc822 = [
      "From: Alice <alice@example.com>",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Caf=C3=A9 meeting =\r\nat 3pm.",
      "--inner",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>HTML version ignored when plain exists</p>",
      "--inner--",
      "--outer",
      'Content-Type: text/plain; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      "",
      "SECRET ATTACHMENT TEXT MUST NOT BE INDEXED",
      "--outer",
      'Content-Type: application/pdf; name="huge.pdf"',
      'Content-Disposition: attachment; filename="huge.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      bigAttachment,
      "--outer--",
      "",
    ].join("\r\n");

    const text = extractSearchableText(encode(rfc822));
    expect(text).toBe("Café meeting at 3pm.");
  });

  it("falls back to HTML body and decodes base64 and non-UTF-8 charsets", () => {
    const htmlBase64 = Buffer.from("<p>Hello <b>world</b>&nbsp;&mdash; ready</p>", "utf8").toString(
      "base64",
    );
    const rfc822 = [
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      htmlBase64,
    ].join("\r\n");
    expect(extractSearchableText(encode(rfc822))).toBe("Hello world — ready");

    const latin1 = [
      "Content-Type: text/plain; charset=iso-8859-1",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "R=E9sum=E9",
    ].join("\r\n");
    expect(extractSearchableText(encode(latin1))).toBe("Résumé");
  });

  it("extracts the trailing part when a multipart message has no closing boundary", () => {
    const truncated = [
      'Content-Type: multipart/alternative; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "truncated body",
    ].join("\r\n");
    expect(extractSearchableText(encode(truncated))).toBe("truncated body");
  });
});
