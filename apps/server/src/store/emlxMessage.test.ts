import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { messageContent, parseMessageBytes, parseMessageFile } from "./emlxMessage.ts";

const headerValue = fc.constantFrom(
  "plain",
  "=?utf-8?B?w6nDqQ==?=",
  "=?iso-8859-1?Q?caf=E9?=",
  "=?bogus?X?abc?=",
  "=?utf-8?q?broken",
  '"Smith, John" <j@x.example>',
  "<>",
  "",
  "éé",
);

const contentType = fc.constantFrom(
  "text/plain; charset=utf-8",
  "text/plain; charset=iso-2022-jp",
  "text/plain; charset=nonsense",
  "text/html; charset=windows-1252",
  "image/png",
  "text/calendar; method=REQUEST",
  "application/octet-stream",
  "message/rfc822",
  "text/x-amp-html",
);

const encoding = fc.constantFrom("7bit", "base64", "quoted-printable", "8bit", "x-uuencode", "");

const body = fc.constantFrom(
  "hello",
  "=E9=\r\n=ZZ=",
  "aGVsbG8=\r\n!!!",
  "<p onclick=x>hi<img src=cid:a></p>",
  "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261201T100000Z\r\nRRULE:FREQ=WEEKLY;UNTIL=20271201T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR",
  "\u0000\u0001",
  "",
);

const { part } = fc.letrec<{ part: string; multipart: string; leaf: string }>((tie) => ({
  part: fc.oneof({ depthSize: "small" }, tie("leaf"), tie("multipart")),
  leaf: fc
    .tuple(contentType, encoding, headerValue, fc.constantFrom("inline", "attachment", ""), body)
    .map(([type, transfer, name, disposition, content]) => {
      const headers = [
        `Content-Type: ${type}; name="${name}"`,
        transfer === "" ? "" : `Content-Transfer-Encoding: ${transfer}`,
        disposition === "" ? "" : `Content-Disposition: ${disposition}; filename="${name}"`,
        "Content-ID: <a>",
      ].filter((line) => line !== "");
      return `${headers.join("\r\n")}\r\n\r\n${content}`;
    }),
  multipart: fc
    .tuple(
      fc.constantFrom("mixed", "alternative", "related", "signed"),
      fc.constantFrom("b1", "b2", "", "a b"),
      fc.array(tie("part"), { maxLength: 3 }),
      fc.boolean(),
    )
    .map(([kind, boundary, parts, closed]) => {
      const inner = parts.map((child) => `--${boundary}\r\n${child}\r\n`).join("");
      return `Content-Type: multipart/${kind}; boundary="${boundary}"\r\n\r\n${inner}${closed ? `--${boundary}--` : ""}`;
    }),
}));

const message = fc
  .tuple(headerValue, headerValue, part)
  .map(
    ([subject, from, root]) =>
      `Subject: ${subject}\r\nFrom: ${from}\r\nTo: ${from}\r\nMIME-Version: 1.0\r\n${root}`,
  );

function readMessage(raw: string) {
  return Effect.runPromiseExit(
    parseMessageFile(
      { raw: new TextEncoder().encode(raw), isPartial: false },
      "/nonexistent",
      1,
    ).pipe(Effect.flatMap(messageContent), Effect.provide(NodeServices.layer)),
  );
}

describe("reading a message", () => {
  it("reads any message, however malformed, or says it cannot", async () => {
    await fc.assert(
      fc.asyncProperty(message, async (raw) => {
        const exit = await readMessage(raw);
        if (Exit.isFailure(exit)) expect(String(exit.cause)).toContain("MessageParseError");
      }),
      { numRuns: 200 },
    );
  });

  it("finishes promptly on a header-only inline message/rfc822 part", async () => {
    const forwardedWithNoBody = "Content-Type: message/rfc822\r\nContent-Disposition: inline\r\n";
    const exit = await Effect.runPromiseExit(
      parseMessageBytes(new TextEncoder().encode(forwardedWithNoBody)),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("parses nested MIME partIds, RFC 2231/2047 filenames, address groups and lazy PDF preview", async () => {
    const pdfRaw = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(200_000, 0x41)]);
    const pdfB64 = pdfRaw.toString("base64").replace(/.{76}/g, "$&\r\n");
    const raw = [
      'To: "Doe, Jane" <jane@example.com>, Team: a@b.com, Bob (Work) <bob@c.com>;, =?UTF-8?B?SsO8cmdlbg==?= <j@d.com>',
      "Message-ID: msg@host",
      "In-Reply-To: <prev@host>",
      "References: <r1@h> r2@h",
      "Content-Type: multipart/mixed; boundary=m",
      "",
      "--m",
      "Content-Type: multipart/alternative; boundary=a",
      "",
      "--a",
      "Content-Type: text/plain",
      "",
      "hello plain",
      "--a",
      "Content-Type: multipart/related; boundary=r",
      "",
      "--r",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p><img src="cid:logo1"></p>',
      "--r",
      'Content-Type: image/png; name="logo.png"',
      "Content-ID: <logo1>",
      'Content-Disposition: inline; filename="logo.png"',
      "Content-Transfer-Encoding: base64",
      "",
      "iVBORw0KGgo=",
      "--r--",
      "--a--",
      "--m",
      "Content-Type: application/octet-stream",
      "Content-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      pdfB64,
      "--m",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="omitted.pdf"',
      "Content-Transfer-Encoding: base64",
      "X-Apple-Content-Length: 7800",
      "",
      "--m--",
    ].join("\r\n");

    const parsed = await Effect.runPromise(
      parseMessageFile(
        { raw: new TextEncoder().encode(raw), isPartial: true },
        "/nonexistent",
        1,
      ).pipe(Effect.provide(NodeServices.layer)),
    );
    const content = await Effect.runPromise(
      messageContent(parsed).pipe(Effect.provide(NodeServices.layer)),
    );

    expect(content.to).toEqual([
      { name: "Doe, Jane", address: "jane@example.com" },
      { name: null, address: "a@b.com" },
      { name: "Bob", address: "bob@c.com" },
      { name: "Jürgen", address: "j@d.com" },
    ]);
    expect(content.replyHeaders).toEqual({
      messageId: "<msg@host>",
      inReplyTo: "<prev@host>",
      references: ["<r1@h>", "<r2@h>"],
    });
    expect(content.body.text).toBe("hello plain");
    expect(content.body.html).toContain("data:image/png;base64,iVBORw0KGgo=");

    const [logo, pdf, omitted] = content.attachments;
    expect(logo).toMatchObject({
      id: "1.2.2",
      fileName: "logo.png",
      mimeType: "image/png",
      isInline: true,
      contentId: "logo1",
      isDownloaded: true,
    });
    expect(pdf).toMatchObject({
      id: "2",
      fileName: "résumé.pdf",
      mimeType: "application/pdf",
      size: pdfRaw.length,
      isInline: false,
      isDownloaded: true,
      preview: { _tag: "pdf" },
    });
    expect(parsed.attachments[1]?.source?.content._tag).toBe("raw");
    expect(omitted).toMatchObject({
      id: "3",
      fileName: "omitted.pdf",
      size: 5700,
      isDownloaded: false,
    });
  });

  it("excludes unnamed AMP parts, unflows format=flowed text, normalizes CRLF and decodes raw UTF-8 headers", async () => {
    const ampRaw = [
      "Content-Type: multipart/alternative; boundary=a",
      "",
      "--a",
      "Content-Type: text/plain",
      "",
      "para one",
      "",
      "para two",
      "--a",
      'Content-Type: text/x-amp-html; charset="UTF-8"',
      "",
      "<html amp4email></html>",
      "--a",
      "Content-Type: text/html",
      "",
      "<p>h</p>",
      "--a--",
    ].join("\r\n");
    const ampExit = await readMessage(ampRaw);
    expect(Exit.isSuccess(ampExit)).toBe(true);
    if (Exit.isSuccess(ampExit)) {
      expect(ampExit.value.attachments).toEqual([]);
      expect(ampExit.value.body.text).toBe("para one\n\npara two");
    }

    const flowedRaw = [
      "To: Jürgen Müller <j@d.com>",
      "Content-Type: text/plain; charset=utf-8; format=flowed",
      "",
      "This paragraph is soft wrapped ",
      "by the sender and is one ",
      "line.",
      " >stuffed",
      "",
    ].join("\r\n");
    const flowedExit = await readMessage(flowedRaw);
    expect(Exit.isSuccess(flowedExit)).toBe(true);
    if (Exit.isSuccess(flowedExit)) {
      expect(flowedExit.value.to).toEqual([{ name: "Jürgen Müller", address: "j@d.com" }]);
      expect(flowedExit.value.body.text).toBe(
        "This paragraph is soft wrapped by the sender and is one line.\n>stuffed",
      );
    }

    const quotedFlowedRaw = [
      "Content-Type: text/plain; charset=utf-8; format=flowed",
      "",
      "> This is a long quoted paragraph that the sender soft wrapped ",
      "> across two lines.",
      "> ",
      "> Second quoted paragraph.",
      "",
    ].join("\r\n");
    const quotedFlowedExit = await readMessage(quotedFlowedRaw);
    expect(Exit.isSuccess(quotedFlowedExit)).toBe(true);
    if (Exit.isSuccess(quotedFlowedExit)) {
      expect(quotedFlowedExit.value.body.text).toBe(
        "> This is a long quoted paragraph that the sender soft wrapped across two lines.\n> \n> Second quoted paragraph.",
      );
    }
  });
});
