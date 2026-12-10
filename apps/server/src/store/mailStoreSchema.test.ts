// @effect-diagnostics nodeBuiltinImport:off -- Tests SQLite schema inspection and dynamic INDEXED BY fallback in memory.
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { hasSupportedSchema, inspectSchema, stripMissingIndexHints } from "./mailStoreSchema.ts";

function createMinimalStore(options: { readonly includeIndexes: boolean }): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE messages (
      ROWID INTEGER PRIMARY KEY,
      message_id INTEGER,
      global_message_id INTEGER,
      sender INTEGER,
      subject_prefix TEXT,
      subject INTEGER,
      summary INTEGER,
      date_sent REAL,
      date_received REAL,
      mailbox INTEGER,
      read INTEGER,
      flagged INTEGER,
      deleted INTEGER,
      conversation_id INTEGER
    );
    CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT);
    CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT, comment TEXT);
    CREATE TABLE summaries (ROWID INTEGER PRIMARY KEY, summary TEXT);
    CREATE TABLE mailboxes (
      ROWID INTEGER PRIMARY KEY,
      url TEXT,
      total_count INTEGER,
      unread_count INTEGER,
      deleted_count INTEGER,
      source INTEGER
    );
    CREATE TABLE labels (message_id INTEGER, mailbox_id INTEGER);
    CREATE TABLE message_global_data (ROWID INTEGER PRIMARY KEY, message_id_header TEXT);
    CREATE TABLE attachments (message INTEGER, attachment_id TEXT, name TEXT);
    CREATE TABLE recipients (message INTEGER, address INTEGER, type INTEGER, position INTEGER);
    CREATE TABLE properties (key TEXT, value TEXT);
  `);
  if (options.includeIndexes) {
    db.exec(`
      CREATE INDEX messages_deleted_date_received_index ON messages (deleted, date_received);
      CREATE INDEX messages_mailbox_date_received_index ON messages (mailbox, date_received);
      CREATE INDEX messages_flagged_index ON messages (flagged);
      CREATE INDEX messages_conversation_id_index ON messages (conversation_id);
      CREATE INDEX messages_message_id_mailbox_index ON messages (message_id, mailbox);
      CREATE INDEX messages_global_message_id_mailbox_index ON messages (global_message_id, mailbox);
      CREATE INDEX messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
        ON messages (read, deleted, global_message_id, mailbox) WHERE read = 0 AND deleted = 0;
      CREATE INDEX messages_sender_index ON messages (sender);
      CREATE INDEX recipients_address_index ON recipients (address);
    `);
  }
  return db;
}

describe("mailStoreSchema", () => {
  it("accepts a store whose required columns exist even when optional indexes are absent", () => {
    const db = createMinimalStore({ includeIndexes: false });
    try {
      const inspection = inspectSchema(db);
      expect(inspection.supported).toBe(true);
      expect(inspection.missingColumns).toEqual([]);
      expect(inspection.missingIndexes).toContain(
        "messages_read_deleted_global_message_id_mailbox_read0_deleted0_index",
      );
      expect(hasSupportedSchema(db)).toBe(true);
    } finally {
      db.close();
    }
  });

  it("reports missing required columns and marks the store unsupported", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE messages (ROWID INTEGER PRIMARY KEY, read INTEGER)");
      const inspection = inspectSchema(db);
      expect(inspection.supported).toBe(false);
      expect(inspection.missingColumns).toContain("messages.conversation_id");
      expect(inspection.missingColumns).toContain("mailboxes.url");
      expect(hasSupportedSchema(db)).toBe(false);
    } finally {
      db.close();
    }
  });

  it("keeps present INDEXED BY hints and strips missing ones so queries still execute", () => {
    const db = createMinimalStore({ includeIndexes: false });
    try {
      db.exec("CREATE INDEX messages_flagged_index ON messages (flagged)");
      db.exec(
        "INSERT INTO messages (ROWID, mailbox, read, flagged, deleted) VALUES (1, 10, 0, 1, 0)",
      );
      const inspection = inspectSchema(db);

      const flaggedSql =
        "SELECT ROWID FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1";
      expect(stripMissingIndexHints(flaggedSql, inspection.availableIndexes)).toBe(flaggedSql);

      const unreadSql =
        "SELECT ROWID FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index WHERE read = 0 AND deleted = 0";
      const rewritten = stripMissingIndexHints(unreadSql, inspection.availableIndexes);
      expect(rewritten).not.toContain("INDEXED BY");
      const rows = db.prepare(rewritten).all();
      expect(rows).toEqual([{ ROWID: 1 }]);
    } finally {
      db.close();
    }
  });
});
