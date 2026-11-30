import {
  MailboxId,
  MessageId,
  MessageNotFoundError,
  type MessageRef,
  type SenderSweepInput,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { readCatalog } from "../store/mailboxCatalog.ts";
import * as MailStoreDatabase from "../store/MailStoreDatabase.ts";
import type { OpenMailStore } from "../store/MailStoreDatabase.ts";
import { headerMatches, idsParameter, keyLookupFor, messageKeyFor } from "../store/messageRows.ts";
import * as SenderSweep from "./SenderSweep.ts";

const SENDER_BY_ROW_SQL = `SELECT lower(a.address) AS address, g.message_id_header AS header
  FROM messages m JOIN addresses a ON a.ROWID = m.sender
  LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id WHERE m.ROWID = ?`;
const SENDER_BY_HASH_SQL = `SELECT lower(a.address) AS address, g.message_id_header AS header
  FROM messages m JOIN addresses a ON a.ROWID = m.sender
  LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id WHERE m.message_id = ?`;
const SENDER_BY_GLOBAL_ID_SQL = `SELECT lower(a.address) AS address FROM messages m
  JOIN addresses a ON a.ROWID = m.sender WHERE m.global_message_id = ? LIMIT 1`;
const SENDER_ROWS_SQL = "SELECT ROWID AS rowId FROM addresses WHERE lower(address) = ?";
const CONVERSATIONS_SQL = `SELECT DISTINCT m.conversation_id AS conversation
  FROM messages m INDEXED BY messages_sender_index
  WHERE m.sender IN (SELECT value FROM json_each(?)) AND m.deleted = 0 AND (
    m.mailbox IN (SELECT value FROM json_each(?)) OR EXISTS (
      SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND l.mailbox_id IN (SELECT value FROM json_each(?))))`;
const INBOX_MESSAGES_SQL = `SELECT m.ROWID AS rowId, m.mailbox AS mailbox, m.global_message_id AS globalId,
    g.message_id_header AS header,
    (SELECT l.mailbox_id FROM labels l WHERE l.message_id = m.ROWID AND l.mailbox_id IN (SELECT value FROM json_each(?)) LIMIT 1) AS inboxLabel
  FROM messages m LEFT JOIN message_global_data g ON g.ROWID = m.global_message_id
  WHERE m.conversation_id IN (SELECT value FROM json_each(?))
    AND m.sender IN (SELECT value FROM json_each(?)) AND m.deleted = 0
  ORDER BY m.date_received DESC`;

interface SenderRow {
  readonly address: string;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numberOf(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

/** The sender of the message the ref names, found again by its Message-ID if it has moved. */
function senderOf(store: OpenMailStore, ref: MessageRef): SenderRow | null {
  const lookup = keyLookupFor(ref.key);
  const byRow = store.statement(SENDER_BY_ROW_SQL).get(Number(ref.id));
  const rowAddress = textOf(byRow?.address);
  if (rowAddress !== null && headerMatches(textOf(byRow?.header), lookup)) {
    return { address: rowAddress };
  }
  if (lookup._tag === "globalId") {
    const address = textOf(store.statement(SENDER_BY_GLOBAL_ID_SQL).get(lookup.globalId)?.address);
    return address === null ? null : { address };
  }
  for (const row of store.statement(SENDER_BY_HASH_SQL).all(lookup.hash)) {
    const address = textOf(row.address);
    if (address !== null && headerMatches(textOf(row.header), lookup)) return { address };
  }
  return null;
}

/** Every inbox message the sender wrote, newest first, and how many conversations they are in. */
function sweepFor(store: OpenMailStore, address: string) {
  const inboxes = readCatalog(store).mailboxes.filter(
    (mailbox) => mailbox.visible && mailbox.role === "inbox",
  );
  const storage = inboxes.filter((mailbox) => mailbox.sourceRowId === null);
  const labels = inboxes.filter((mailbox) => mailbox.sourceRowId !== null);
  const storageIds = idsParameter(storage.map((mailbox) => mailbox.rowId));
  const labelIds = idsParameter(labels.map((mailbox) => mailbox.rowId));
  const storageRows = new Set(storage.map((mailbox) => mailbox.rowId));
  const senderRows = store
    .statement(SENDER_ROWS_SQL)
    .all(address)
    .map((row) => numberOf(row.rowId));
  const conversations = store
    .statement(CONVERSATIONS_SQL)
    .all(idsParameter(senderRows), storageIds, labelIds)
    .map((row) => numberOf(row.conversation));
  const messages: Array<MessageRef> = [];
  const seen = new Set<number>();
  for (const row of store
    .statement(INBOX_MESSAGES_SQL)
    .all(labelIds, idsParameter(conversations), idsParameter(senderRows))) {
    const rowId = numberOf(row.rowId);
    const mailbox = numberOf(row.mailbox);
    const inboxLabel = row.inboxLabel === null ? null : numberOf(row.inboxLabel);
    const inboxRow = storageRows.has(mailbox) ? mailbox : inboxLabel;
    if (inboxRow === null || seen.has(rowId)) continue;
    seen.add(rowId);
    messages.push({
      id: MessageId.make(String(rowId)),
      key: messageKeyFor(textOf(row.header), numberOf(row.globalId)),
      mailboxId: MailboxId.make(String(inboxRow)),
    });
  }
  return { address, conversations: conversations.length, messages };
}

const make = Effect.gen(function* () {
  const database = yield* MailStoreDatabase.MailStoreDatabase;
  return SenderSweep.SenderSweep.of({
    find: Effect.fn("SenderSweepReal.find")(function* (input: SenderSweepInput) {
      const sender = yield* database.use((store) => senderOf(store, input.message));
      if (sender === null) {
        return yield* new MessageNotFoundError({ messageKey: input.message.key });
      }
      return yield* database.use((store) => sweepFor(store, sender.address));
    }),
  });
});

/** Answers from Mail's index: the sender's own inbox messages and the conversations they are in. */
export const layer = Layer.effect(SenderSweep.SenderSweep, make);
