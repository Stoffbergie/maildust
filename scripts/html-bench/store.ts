// @effect-diagnostics nodeBuiltinImport:off -- A development script that reads Apple Mail's index directly, read-only.
import * as NodeOs from "node:os";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";

import {
  messageContent,
  messageDataDirectory,
  parseMessageFile,
  readMessageFile,
} from "../../apps/server/src/store/emlxMessage.ts";
import { readCatalog } from "../../apps/server/src/store/mailboxCatalog.ts";
import type { OpenMailStore } from "../../apps/server/src/store/MailStoreDatabase.ts";
import { numberColumn, textColumn } from "../../apps/server/src/store/messageRows.ts";

export interface IndexedMessage {
  readonly rowId: number;
  readonly mailboxRowId: number;
  readonly conversationId: number;
  readonly isRead: boolean;
  readonly receivedAt: number;
  readonly sender: string;
}

export interface StoredBody {
  readonly html: string | null;
  readonly text: string | null;
}

/** Apple Mail's index opened read-only, shaped the way the server's store code reads it. */
export function openStoreReadOnly(): OpenMailStore {
  const versionRoot = `${NodeOs.homedir()}/Library/Mail/V10`;
  const indexPath = `${versionRoot}/MailData/Envelope Index`;
  const mail = new DatabaseSync(indexPath, { readOnly: true, timeout: 2_000 });
  const uuidRow = mail.prepare("SELECT value FROM properties WHERE key = 'UUID'").get();
  const storeId = typeof uuidRow?.value === "string" ? uuidRow.value : "";
  const statements = new Map<string, StatementSync>();
  const statement = (sql: string) => {
    const cached = statements.get(sql);
    if (cached !== undefined) return cached;
    const prepared = mail.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  };
  return {
    location: { versionRoot, indexPath, walPath: `${indexPath}-wal`, storeId },
    mail,
    searchWriter: mail,
    hasListIdHash: false,
    statement,
  };
}

const MESSAGES_SQL = `SELECT m.ROWID AS rowId, m.mailbox AS mailboxRowId, m.conversation_id AS conversationId,
  m.read AS isRead, m.date_received AS receivedAt, a.address AS sender
  FROM messages m LEFT JOIN addresses a ON a.ROWID = m.sender
  WHERE m.deleted = 0 ORDER BY m.ROWID`;

/** Every message Mail has not deleted, oldest row first. Only the index is read here. */
export function indexedMessages(store: OpenMailStore): ReadonlyArray<IndexedMessage> {
  return store
    .statement(MESSAGES_SQL)
    .all()
    .map((row) => ({
      rowId: numberColumn(row, "rowId"),
      mailboxRowId: numberColumn(row, "mailboxRowId"),
      conversationId: numberColumn(row, "conversationId"),
      isRead: numberColumn(row, "isRead") === 1,
      receivedAt: numberColumn(row, "receivedAt"),
      sender: (textColumn(row, "sender") ?? "").trim().toLowerCase(),
    }));
}

/** A message's body exactly as the server would send it to the reader, or null without a file. */
export function readBody(
  store: OpenMailStore,
  message: IndexedMessage,
): Effect.Effect<StoredBody | null> {
  const mailbox = readCatalog(store).byRowId.get(message.mailboxRowId);
  if (mailbox === undefined) return Effect.succeed(null);
  const dataDirectory = messageDataDirectory(store.location, mailbox, message.rowId);
  return Effect.gen(function* () {
    const file = yield* readMessageFile(dataDirectory, message.rowId);
    if (file === null) return null;
    const parsed = yield* parseMessageFile(file, dataDirectory, message.rowId);
    const content = yield* messageContent(parsed);
    const body: StoredBody = { html: content.body.html, text: content.body.text };
    return body;
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.catchCause(() => Effect.succeed(null)),
  );
}
