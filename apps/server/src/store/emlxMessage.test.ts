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

  it("gives up on a message the parser would wait on forever", async () => {
    const forwardedWithNoBody = "Content-Type: message/rfc822\r\nContent-Disposition: inline\r\n";
    const exit = await Effect.runPromiseExit(
      parseMessageBytes(new TextEncoder().encode(forwardedWithNoBody)),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  }, 20_000);
});
