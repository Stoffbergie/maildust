import type { MessageAction } from "@mailbridge/contracts";

import type { MailScript, ScriptMailbox } from "../MailScripting.ts";
import {
  accountSpecifier,
  indent,
  lines,
  mailboxPathText,
  mailboxSpecifier,
  messageSpecifier,
  quoteText,
} from "./appleScriptText.ts";

/** The word each message's line reports on success; anything else is an AppleScript error number. */
export const MESSAGE_APPLIED = "ok";

/** What the script returns, followed by the error number, when it could not make the mailbox. */
export const MAILBOX_NOT_MADE = "mailboxNotMade";

/** The first line of a script that looked the archive up, followed by the mailbox it used. */
export const ARCHIVE_USED = "archive";

/** The name Mail gives an archive it makes. */
export const MADE_ARCHIVE_NAME = "Archive";

/** Where a settle looks for an account's archive in Mail before making one. */
export interface ArchiveLookup {
  readonly accountId: ScriptMailbox["accountId"];
  /** Paths to look for, in order: the account's configured archive, then every archive name. */
  readonly candidates: ReadonlyArray<string>;
}

/**
 * Not yet run against Mail. Finds the account's archive by looking, in Mail's turn, for each
 * candidate path in order, and makes an "Archive" at the top of the account only when none
 * exists, as Mail does the first time something is archived there. `make new mailbox` runs
 * inside a `tell` of the account, so the mailbox is made on the server and not On My Mac. The
 * script's first line names the archive it used.
 */
function archiveLookupLines(lookup: ArchiveLookup): ReadonlyArray<string> {
  const account = accountSpecifier({ accountId: lookup.accountId, path: [], isLocal: false });
  const candidates = lookup.candidates.map(quoteText).join(", ");
  return [
    `set targetAccount to ${account}`,
    'set archiveName to ""',
    `repeat with candidateName in {${candidates}}`,
    ...indent(1, [
      'if archiveName is "" then',
      ...indent(1, [
        "if exists mailbox (contents of candidateName) of targetAccount then set archiveName to (contents of candidateName)",
      ]),
      "end if",
    ]),
    "end repeat",
    'if archiveName is "" then',
    ...indent(1, [
      "try",
      ...indent(1, [
        `tell targetAccount to make new mailbox with properties {name:${quoteText(MADE_ARCHIVE_NAME)}}`,
        `set archiveName to ${quoteText(MADE_ARCHIVE_NAME)}`,
      ]),
      "on error number errorNumber",
      ...indent(1, [`return "${MAILBOX_NOT_MADE} " & (errorNumber as text)`]),
      "end try",
    ]),
    "end if",
  ];
}

/** Proven on macOS 27.2.1: forty of forty toggles reached the index. */
function markReadCommand(message: string): string {
  return `set read status of (${message}) to true`;
}

/** Proven on macOS 27.2.1. */
function markUnreadCommand(message: string): string {
  return `set read status of (${message}) to false`;
}

/** Proven on macOS 27.2.1. */
function flagCommand(message: string): string {
  return `set flagged status of (${message}) to true`;
}

/** Proven on macOS 27.2.1. */
function unflagCommand(message: string): string {
  return `set flagged status of (${message}) to false`;
}

/** Proven on macOS 27.2.1: Mail moves the message to the account's Trash. */
function trashCommand(message: string): string {
  return `delete (${message})`;
}

/** Not yet run against Mail. Uses the dictionary's `move ... to <mailbox>`. */
function archiveCommand(message: string, archiveMailbox: ScriptMailbox): string {
  return `move (${message}) to ${mailboxSpecifier(archiveMailbox)}`;
}

/** Not yet run against Mail. Uses the dictionary's `move ... to <mailbox>`. */
function moveCommand(message: string, destination: ScriptMailbox): string {
  return `move (${message}) to ${mailboxSpecifier(destination)}`;
}

function commandFor(
  action: MessageAction["_tag"],
  message: string,
  destination: ScriptMailbox | null,
  lookedUp: boolean,
): string {
  if (lookedUp) return `move (${message}) to mailbox archiveName of targetAccount`;
  switch (action) {
    case "markRead":
      return markReadCommand(message);
    case "markUnread":
      return markUnreadCommand(message);
    case "flag":
      return flagCommand(message);
    case "unflag":
      return unflagCommand(message);
    case "trash":
      return trashCommand(message);
    case "archive":
    case "move":
      if (destination === null) throw new Error(`The ${action} script needs a destination.`);
      if (action === "archive") return archiveCommand(message, destination);
      return moveCommand(message, destination);
  }
}

/**
 * One script for many messages in one mailbox. Each message runs in its own `try`, so one missing
 * message does not stop the rest, and the script returns one line per message: `ok` or the
 * AppleScript error number.
 */
export function messageActionScript(options: {
  readonly action: MessageAction["_tag"];
  readonly source: ScriptMailbox;
  readonly messageIds: ReadonlyArray<string>;
  readonly destination: ScriptMailbox | null;
  /** For an archive into an account whose archive the store has not listed: where to look. */
  readonly archiveLookup?: ArchiveLookup | null;
}): MailScript {
  const archiveLookup = options.archiveLookup ?? null;
  const perMessage = options.messageIds.flatMap((messageId) => [
    "try",
    ...indent(1, [
      commandFor(
        options.action,
        messageSpecifier(options.source, messageId),
        options.destination,
        archiveLookup !== null,
      ),
      `set end of outcomes to "${MESSAGE_APPLIED}"`,
    ]),
    "on error number errorNumber",
    ...indent(1, ["set end of outcomes to (errorNumber as text)"]),
    "end try",
  ]);
  const source = lines(
    'tell application "Mail"',
    indent(1, [
      ...(archiveLookup === null ? [] : archiveLookupLines(archiveLookup)),
      archiveLookup === null
        ? "set outcomes to {}"
        : `set outcomes to {"${ARCHIVE_USED} " & archiveName}`,
      ...perMessage,
      "set AppleScript's text item delimiters to linefeed",
      "return outcomes as text",
    ]),
    "end tell",
  );
  return {
    name: options.action,
    source,
    intent: {
      _tag: "messageAction",
      action: options.action,
      source: options.source,
      messageIds: options.messageIds,
      destination: options.destination,
      archiveLookup,
    },
  };
}
