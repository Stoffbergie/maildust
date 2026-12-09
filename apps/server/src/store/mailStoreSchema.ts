// @effect-diagnostics nodeBuiltinImport:off -- Apple Mail's index is SQLite and node:sqlite reads it without a native build.
import type { DatabaseSync } from "node:sqlite";

const REQUIRED_COLUMNS: ReadonlyArray<readonly [table: string, columns: ReadonlyArray<string>]> = [
  [
    "messages",
    [
      "message_id",
      "global_message_id",
      "sender",
      "subject_prefix",
      "subject",
      "summary",
      "date_sent",
      "date_received",
      "mailbox",
      "read",
      "flagged",
      "deleted",
      "conversation_id",
    ],
  ],
  ["subjects", ["subject"]],
  ["addresses", ["address", "comment"]],
  ["summaries", ["summary"]],
  ["mailboxes", ["url", "total_count", "unread_count", "deleted_count", "source"]],
  ["labels", ["message_id", "mailbox_id"]],
  ["message_global_data", ["message_id_header"]],
  ["attachments", ["message", "attachment_id", "name"]],
  ["recipients", ["message", "address", "type", "position"]],
  ["properties", ["key", "value"]],
];

/** Indexes the queries name with `INDEXED BY`; a missing one would fail every such query. */
const REQUIRED_INDEXES: ReadonlyArray<string> = [
  "messages_deleted_date_received_index",
  "messages_mailbox_date_received_index",
  "messages_flagged_index",
  "messages_conversation_id_index",
  "messages_message_id_mailbox_index",
  "messages_global_message_id_mailbox_index",
  "messages_read_deleted_global_message_id_mailbox_read0_deleted0_index",
];

export function hasSupportedSchema(database: DatabaseSync): boolean {
  const columnsOf = database.prepare("SELECT name FROM pragma_table_info(?)");
  for (const [table, columns] of REQUIRED_COLUMNS) {
    const present = new Set(columnsOf.all(table).map((row) => row.name));
    for (const column of columns) {
      if (!present.has(column)) return false;
    }
  }
  const indexNames = new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => row.name),
  );
  return REQUIRED_INDEXES.every((index) => indexNames.has(index));
}

/** Maildust's own full-text index, kept in its application support folder. */
export const SEARCH_INDEX_SCHEMA = `
  CREATE TABLE IF NOT EXISTS documents (
    global_id INTEGER PRIMARY KEY,
    state INTEGER NOT NULL,
    snippet TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS documents_state_index ON documents (state);
  CREATE VIRTUAL TABLE IF NOT EXISTS bodies USING fts5(
    body,
    content = '',
    contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2'
  );
`;
