import type { AccountId } from "@maildust/contracts";

import type { MailScript, ScriptMailbox } from "../MailScripting.ts";
import { indent, lines, mailboxPathText, mailboxSpecifier, quoteText } from "./appleScriptText.ts";

/** The custom error number the send script raises when Mail would not use the draft's sender. */
export const SENDER_REJECTED_ERROR = 1001;

/** The custom error number the send script raises for any failure before it asked Mail to send. */
export const FAILED_BEFORE_SEND_ERROR = 1002;

/** Proven on macOS 27.2.1: Mail imports the package into `Import/<Name>` or `Import-<N>/<Name>`. */
export function importMailboxScript(packagePath: string): MailScript {
  return {
    name: "importMailbox",
    source: `tell application "Mail" to import Mail mailbox at (POSIX file ${quoteText(packagePath)})`,
    intent: { _tag: "importMailbox", packagePath },
  };
}

/**
 * Closes every Mail message viewer window without touching compose windows, so a quiet Mail
 * drops its AppKit viewer and WebKit renderer processes while continuing to sync.
 */
export function closeMailViewersScript(): MailScript {
  const source = lines(
    'tell application "Mail"',
    indent(1, [
      "set closedCount to 0",
      "repeat with viewerIndex from (count of message viewers) to 1 by -1",
      ...indent(1, [
        "close window of message viewer viewerIndex",
        "set closedCount to closedCount + 1",
      ]),
      "end repeat",
      "return closedCount as text",
    ]),
    "end tell",
  );
  return { name: "closeMailViewers", source, intent: { _tag: "closeMailViewers" } };
}

/**
 * Only run while Mail is hidden or runs with no Dock icon: minimises every viewer window that is
 * not minimised yet, so the redirect that follows leaves Mail out of sight. Not yet run against
 * Mail.
 */
export function keepMailInvisibleScript(): MailScript {
  const source = lines(
    'tell application "Mail"',
    indent(1, [
      "set minimisedCount to 0",
      "repeat with viewerIndex from 1 to (count of message viewers)",
      ...indent(1, [
        "set viewerWindow to window of message viewer viewerIndex",
        "if not (miniaturized of viewerWindow) then",
        ...indent(1, [
          "set miniaturized of viewerWindow to true",
          "set minimisedCount to minimisedCount + 1",
        ]),
        "end if",
      ]),
      "end repeat",
      "return minimisedCount as text",
    ]),
    "end tell",
  );
  return { name: "keepMailInvisible", source, intent: { _tag: "keepMailInvisible" } };
}

function recipientLines(kind: "to" | "cc" | "bcc", addresses: ReadonlyArray<string>) {
  return addresses.map(
    (address) =>
      `tell r to make new ${kind} recipient at end of ${kind} recipients with properties {address:${quoteText(address)}}`,
  );
}

/**
 * Proven on macOS 27.2.1, with two additions: the sender is read back and the send is abandoned,
 * unsent, if Mail did not take the draft's address; and every failure before `send` is re-raised
 * as `FAILED_BEFORE_SEND_ERROR` (the sender check and a missing Automation permission keep their
 * own numbers), so an error with any other number may have come from `send` itself.
 * Returns `true sender=<address>` on success.
 */
export function redirectAndSendScript(options: {
  readonly importedPath: ReadonlyArray<string>;
  readonly accountId: AccountId;
  readonly sender: string;
  readonly to: ReadonlyArray<string>;
  readonly cc: ReadonlyArray<string>;
  readonly bcc: ReadonlyArray<string>;
}): MailScript {
  const sender = quoteText(options.sender);
  const source = lines(
    'tell application "Mail"',
    indent(1, [
      "try",
      ...indent(1, [
        `set src to first message of mailbox ${quoteText(mailboxPathText(options.importedPath))}`,
        "set r to redirect src without opening window",
        ...recipientLines("to", options.to),
        ...recipientLines("cc", options.cc),
        ...recipientLines("bcc", options.bcc),
        `set sender of r to ${sender}`,
        "set senderUsed to sender of r",
        "set senderAddressUsed to extract address from senderUsed",
        `if senderAddressUsed is not ${sender} then`,
        ...indent(1, [
          "close r saving no",
          `error "Mail did not take the sender." number ${SENDER_REJECTED_ERROR}`,
        ]),
        "end if",
      ]),
      "on error errorText number errorNumber",
      ...indent(1, [
        `if errorNumber is ${SENDER_REJECTED_ERROR} or errorNumber is -1743 then error errorText number errorNumber`,
        `error errorText number ${FAILED_BEFORE_SEND_ERROR}`,
      ]),
      "end try",
      "set sent to send r",
      'return (sent as text) & " sender=" & senderUsed',
    ]),
    "end tell",
  );
  return {
    name: "redirectAndSend",
    source,
    intent: {
      _tag: "redirectAndSend",
      importedPath: options.importedPath,
      accountId: options.accountId,
      sender: options.sender,
      to: options.to,
      cc: options.cc,
      bcc: options.bcc,
    },
  };
}

/** Deletes the imported copy once it was sent. The emptied import folder stays behind. */
export function deleteImportedScript(importedPath: ReadonlyArray<string>): MailScript {
  return {
    name: "deleteImported",
    source: lines(
      'tell application "Mail"',
      indent(1, [`delete (first message of mailbox ${quoteText(mailboxPathText(importedPath))})`]),
      "end tell",
    ),
    intent: { _tag: "deleteImported", importedPath },
  };
}

/**
 * Seen on macOS 27.2.1 with an Exchange account: Mail autosaves the redirect to the account's
 * Drafts, as a draft that carries the sent Message-ID in `Resent-Message-ID`, and never removes
 * it. Deletes every such draft. Returns how many it deleted. Not yet run against Mail.
 */
export function deleteAutosavedDraftsScript(options: {
  readonly drafts: ScriptMailbox;
  readonly messageId: string;
}): MailScript {
  const marker = quoteText(`Resent-Message-ID: ${options.messageId}`);
  return {
    name: "deleteAutosavedDrafts",
    source: lines(
      'tell application "Mail"',
      indent(1, [
        "set strays to {}",
        `repeat with candidate in (messages of ${mailboxSpecifier(options.drafts)})`,
        ...indent(1, [
          `if (all headers of candidate) contains ${marker} then set end of strays to contents of candidate`,
        ]),
        "end repeat",
        "repeat with stray in strays",
        ...indent(1, ["delete stray"]),
        "end repeat",
        "return (count of strays) as text",
      ]),
      "end tell",
    ),
    intent: { _tag: "deleteAutosavedDrafts", drafts: options.drafts, messageId: options.messageId },
  };
}
