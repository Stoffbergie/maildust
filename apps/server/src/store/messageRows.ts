// @effect-diagnostics nodeBuiltinImport:off -- Mail keys messages by an MD5 of their Message-ID, and SQLite rows come from node:sqlite.
import { createHash } from "node:crypto";
import type { SQLOutputValue } from "node:sqlite";

import {
  AccountId,
  ConversationId,
  MailboxId,
  MessageCursor,
  MessageId,
  MessageKey,
  type Address,
  type ConversationMember,
  type MessageSummary,
} from "@mailbridge/contracts";
import { decodeEncodedWords } from "@mailbridge/shared/encodedWords";
import { rowSnippet } from "@mailbridge/shared/snippet";
import * as DateTime from "effect/DateTime";

import { listSenderName } from "../senderName/senderDisplayName.ts";

import type { MailboxCatalog } from "./mailboxCatalog.ts";
import { repairKey } from "./storedNames.ts";

export type SqlRow = Record<string, SQLOutputValue>;

const SNIPPET_LENGTH = 200;
const STAND_IN_KEY_DOMAIN = "@mailbridge.invalid>";
const UNKNOWN_SENDER = "unknown";

/** Everything a list row needs, from Mail's index and the search index's snippets. */
export const SUMMARY_COLUMNS = `
  m.ROWID AS rowId,
  m.global_message_id AS globalId,
  m.conversation_id AS conversationId,
  m.mailbox AS mailboxRowId,
  m.subject_prefix AS subjectPrefix,
  m.subject AS subjectRowId,
  m.date_sent AS sentAtSeconds,
  s.subject AS subject,
  a.address AS senderAddress,
  a.comment AS senderName,
  m.date_received AS receivedAt,
  coalesce(nullif(substr(sm.summary, 1, 400), ''), d.snippet, '') AS snippet,
  m.read AS isRead,
  m.flagged AS isFlagged,
  EXISTS (SELECT 1 FROM attachments att WHERE att.message = m.ROWID) AS hasAttachments,
  EXISTS (SELECT 1 FROM attachments att WHERE att.message = m.ROWID AND att.name LIKE '%.ics') AS hasInvite,
  (SELECT group_concat(l.mailbox_id) FROM labels l WHERE l.message_id = m.ROWID) AS labelIds,
  g.message_id_header AS messageIdHeader`;

/** What a conversation's other messages in a list need: enough to act on them and count them. */
export const MEMBER_COLUMNS = `
  m.ROWID AS rowId,
  m.global_message_id AS globalId,
  m.mailbox AS mailboxRowId,
  m.subject AS subjectRowId,
  m.date_sent AS sentAtSeconds,
  m.sender AS senderRowId,
  a.address AS senderAddress,
  a.comment AS senderName,
  m.read AS isRead,
  m.flagged AS isFlagged,
  EXISTS (SELECT 1 FROM attachments att WHERE att.message = m.ROWID) AS hasAttachments,
  (SELECT group_concat(l.mailbox_id) FROM labels l WHERE l.message_id = m.ROWID) AS labelIds,
  g.message_id_header AS messageIdHeader`;

export const MEMBER_JOINS = `
  LEFT JOIN addresses a ON a.ROWID = m.sender
  LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id`;

export const SUMMARY_JOINS = `
  LEFT JOIN subjects s ON s.ROWID = m.subject
  LEFT JOIN addresses a ON a.ROWID = m.sender
  LEFT JOIN summaries sm ON sm.ROWID = m.summary
  LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id
  LEFT JOIN search.documents d ON d.global_id = m.global_message_id`;

export function numberColumn(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return Number(value);
  return 0;
}

export function textColumn(row: SqlRow, column: string): string | null {
  const value = row[column];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return null;
}

export function isoFromUnixSeconds(seconds: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000));
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function makeSnippet(text: string): string {
  const collapsed = collapseWhitespace(text);
  if (collapsed.length <= SNIPPET_LENGTH) return collapsed;
  return collapsed.slice(0, SNIPPET_LENGTH);
}

function bareMessageId(header: string): string {
  const trimmed = header.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) return trimmed.slice(1, -1);
  return trimmed;
}

/** A message's key: its Message-ID in angle brackets, or a stand-in when it has none. */
export function messageKeyFor(header: string | null, globalId: number): MessageKey {
  if (header !== null && bareMessageId(header) !== "") {
    return MessageKey.make(`<${bareMessageId(header)}>`);
  }
  return MessageKey.make(`<global-${globalId}${STAND_IN_KEY_DOMAIN}`);
}

/**
 * Which message a row is a copy of. Mail gives copies one id per Message-ID, but different
 * messages can share a Message-ID, so the subject and the date sent are part of it too. A row
 * whose message has no Message-ID is only ever itself.
 */
export function identityOf(row: SqlRow): string {
  const header = textColumn(row, "messageIdHeader");
  if (header === null || bareMessageId(header) === "") return `row-${numberColumn(row, "rowId")}`;
  const globalId = numberColumn(row, "globalId");
  return `${globalId}.${numberColumn(row, "subjectRowId")}.${numberColumn(row, "sentAtSeconds")}`;
}

export type KeyLookup =
  | { readonly _tag: "messageId"; readonly hash: bigint; readonly header: string }
  | { readonly _tag: "globalId"; readonly globalId: number };

/**
 * Mail stores `messages.message_id` as the first eight bytes of the MD5 of the Message-ID without
 * its angle brackets, read as a little-endian signed integer, and indexes it.
 */
export function keyLookupFor(key: MessageKey): KeyLookup {
  const standIn = /^<global-(\d+)@mailbridge\.invalid>$/.exec(key);
  if (standIn !== null) return { _tag: "globalId", globalId: Number(standIn[1]) };
  const bare = bareMessageId(key);
  const digest = createHash("md5").update(bare, "utf8").digest();
  return { _tag: "messageId", hash: digest.readBigInt64LE(0), header: bare };
}

export function headerMatches(header: string | null, lookup: KeyLookup): boolean {
  if (lookup._tag !== "messageId") return true;
  return header !== null && bareMessageId(header) === lookup.header;
}

export function encodeCursor(receivedAt: number, rowId: number): MessageCursor {
  return MessageCursor.make(`v1.${receivedAt}.${rowId}`);
}

export function decodeCursor(cursor: string): { receivedAt: number; rowId: number } | null {
  const match = /^v1\.(-?\d+)\.(\d+)$/.exec(cursor);
  if (match === null) return null;
  return { receivedAt: Number(match[1]), rowId: Number(match[2]) };
}

/**
 * A display name from Mail's index, readable: encoded words Mail left in it are decoded, and a name
 * Mail half decoded is taken from its repair.
 */
export function readableName(
  address: string,
  stored: string | null,
  repairs: ReadonlyMap<string, string>,
): string | null {
  if (stored === null || stored.trim() === "") return null;
  const repaired = repairs.get(repairKey(address, stored));
  if (repaired !== undefined) return repaired;
  const name = decodeEncodedWords(stored).trim();
  return name === "" ? null : name;
}

function senderOf(row: SqlRow, catalog: MailboxCatalog): Address {
  const senderAddress = textColumn(row, "senderAddress");
  const address = senderAddress === null || senderAddress === "" ? UNKNOWN_SENDER : senderAddress;
  return {
    name: readableName(address, textColumn(row, "senderName"), catalog.nameRepairs),
    address,
  };
}

function labelsOf(row: SqlRow): ReadonlyArray<MailboxId> {
  const labelIds = textColumn(row, "labelIds");
  if (labelIds === null || labelIds === "") return [];
  return labelIds.split(",").map((labelId) => MailboxId.make(labelId));
}

export function toSummary(row: SqlRow, catalog: MailboxCatalog): MessageSummary {
  const rowId = numberColumn(row, "rowId");
  const mailboxRowId = numberColumn(row, "mailboxRowId");
  const mailbox = catalog.byRowId.get(mailboxRowId);
  const prefix = textColumn(row, "subjectPrefix") ?? "";
  const subject = `${prefix}${decodeEncodedWords(textColumn(row, "subject") ?? "")}`;
  const from = senderOf(row, catalog);
  return {
    id: MessageId.make(String(rowId)),
    key: messageKeyFor(textColumn(row, "messageIdHeader"), numberColumn(row, "globalId")),
    identity: identityOf(row),
    conversationId: ConversationId.make(String(numberColumn(row, "conversationId"))),
    accountId: mailbox?.accountId ?? AccountId.make("unknown"),
    mailboxId: MailboxId.make(String(mailboxRowId)),
    subject,
    from,
    ...listSenderName({ name: from.name, address: from.address, subject }),
    receivedAt: isoFromUnixSeconds(numberColumn(row, "receivedAt")),
    snippet: makeSnippet(rowSnippet(textColumn(row, "snippet") ?? "", subject)),
    isRead: numberColumn(row, "isRead") !== 0,
    isFlagged: numberColumn(row, "isFlagged") !== 0,
    hasAttachments: numberColumn(row, "hasAttachments") !== 0,
    ...(numberColumn(row, "hasInvite") === 0 ? {} : { hasInvite: true }),
    labels: labelsOf(row),
  };
}

/** A row read with `MEMBER_COLUMNS`, with its sender and whether it has attachments. */
export function toMember(
  row: SqlRow,
  catalog: MailboxCatalog,
): {
  readonly member: ConversationMember;
  readonly from: Address;
  readonly hasAttachments: boolean;
} {
  return {
    member: {
      id: MessageId.make(String(numberColumn(row, "rowId"))),
      key: messageKeyFor(textColumn(row, "messageIdHeader"), numberColumn(row, "globalId")),
      identity: identityOf(row),
      mailboxId: MailboxId.make(String(numberColumn(row, "mailboxRowId"))),
      labels: labelsOf(row),
      isRead: numberColumn(row, "isRead") !== 0,
      isFlagged: numberColumn(row, "isFlagged") !== 0,
    },
    from: senderOf(row, catalog),
    hasAttachments: numberColumn(row, "hasAttachments") !== 0,
  };
}

/** A list of row ids as a `json_each` parameter. */
export function idsParameter(ids: ReadonlyArray<number>): string {
  return JSON.stringify(ids);
}
