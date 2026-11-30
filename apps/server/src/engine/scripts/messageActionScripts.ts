import type { MessageAction } from "@mailbridge/contracts";

import type { MailScript, ScriptMailbox } from "../MailScripting.ts";
import { indent, lines, mailboxSpecifier, messageSpecifier } from "./appleScriptText.ts";

/** The word each message's line reports on success; anything else is an AppleScript error number. */
export const MESSAGE_APPLIED = "ok";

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
): string {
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
}): MailScript {
  const perMessage = options.messageIds.flatMap((messageId) => [
    "try",
    ...indent(1, [
      commandFor(options.action, messageSpecifier(options.source, messageId), options.destination),
      `set end of outcomes to "${MESSAGE_APPLIED}"`,
    ]),
    "on error number errorNumber",
    ...indent(1, ["set end of outcomes to (errorNumber as text)"]),
    "end try",
  ]);
  const source = lines(
    'tell application "Mail"',
    indent(1, [
      "set outcomes to {}",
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
    },
  };
}
