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

/** Indexes queries hint with `INDEXED BY`; missing ones are stripped dynamically on open. */
const EXPECTED_INDEXES: ReadonlyArray<string> = [
  "messages_deleted_date_received_index",
  "messages_mailbox_date_received_index",
  "messages_flagged_index",
  "messages_conversation_id_index",
  "messages_message_id_mailbox_index",
  "messages_global_message_id_mailbox_index",
  "messages_read_deleted_global_message_id_mailbox_read0_deleted0_index",
  "messages_sender_index",
  "recipients_address_index",
];

const INDEXED_BY_PATTERN = /\bINDEXED\s+BY\s+([A-Za-z_][A-Za-z0-9_]*)\b/gi;

export interface SchemaInspection {
  readonly supported: boolean;
  readonly missingColumns: ReadonlyArray<string>;
  readonly missingIndexes: ReadonlyArray<string>;
  readonly availableIndexes: ReadonlySet<string>;
  readonly hasListIdHash: boolean;
}

/**
 * Inspects Apple Mail's Envelope Index for required tables/columns and optional query indexes.
 * Missing indexes do not reject the store: statement preparation strips missing `INDEXED BY` hints.
 */
export function inspectSchema(database: DatabaseSync): SchemaInspection {
  const columnsOf = database.prepare("SELECT name FROM pragma_table_info(?)");
  const missingColumns: Array<string> = [];
  let hasListIdHash = false;
  for (const [table, columns] of REQUIRED_COLUMNS) {
    const present = new Set(columnsOf.all(table).map((row) => row.name));
    if (table === "messages") hasListIdHash = present.has("list_id_hash");
    for (const column of columns) {
      if (!present.has(column)) missingColumns.push(`${table}.${column}`);
    }
  }
  const availableIndexes = new Set<string>();
  for (const row of database.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()) {
    if (typeof row.name === "string") availableIndexes.add(row.name);
  }
  const missingIndexes = EXPECTED_INDEXES.filter((index) => !availableIndexes.has(index));
  return {
    supported: missingColumns.length === 0,
    missingColumns,
    missingIndexes,
    availableIndexes,
    hasListIdHash,
  };
}

export function hasSupportedSchema(database: DatabaseSync): boolean {
  return inspectSchema(database).supported;
}

/** Removes `INDEXED BY <name>` clauses for indexes absent on the current macOS Mail store. */
export function stripMissingIndexHints(sql: string, availableIndexes: ReadonlySet<string>): string {
  return sql.replace(INDEXED_BY_PATTERN, (match, indexName: string) =>
    availableIndexes.has(indexName) ? match : "",
  );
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
