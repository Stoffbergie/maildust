// @effect-diagnostics nodeBuiltinImport:off -- Benchmarks Maildust's real node:sqlite queries and MIME/HTML parsers on a 116k synthetic store.
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import { readCatalog } from "../../apps/server/src/store/mailboxCatalog.ts";
import {
  hasSupportedSchema,
  SEARCH_INDEX_SCHEMA,
} from "../../apps/server/src/store/mailStoreSchema.ts";
import type { OpenMailStore } from "../../apps/server/src/store/MailStoreDatabase.ts";
import { sanitizeMessageHtml } from "../../apps/server/src/store/messageHtml.ts";
import {
  listConversationPage,
  searchConversationPage,
} from "../../apps/server/src/store/messageQueries.ts";
import { parseMimeMessage } from "../../apps/server/src/store/mimeMessage.ts";
import {
  median,
  roundMetric,
  type MetricCheck,
  type MetricSample,
  type SuiteOutput,
} from "./types.ts";

const STORE_VERSION = "v1";
const MESSAGE_COUNT = 116_000;
const BENCH_RUNS = 5;
const BASE_TIMESTAMP = 1_700_000_000;

const SCHEMA_SQL = `
  CREATE TABLE properties (key TEXT, value TEXT);
  CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT);
  CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT, comment TEXT);
  CREATE TABLE summaries (ROWID INTEGER PRIMARY KEY, summary TEXT);
  CREATE TABLE mailboxes (
    ROWID INTEGER PRIMARY KEY,
    url TEXT NOT NULL,
    total_count INTEGER NOT NULL DEFAULT 0,
    unread_count INTEGER NOT NULL DEFAULT 0,
    deleted_count INTEGER NOT NULL DEFAULT 0,
    source INTEGER
  );
  CREATE TABLE message_global_data (ROWID INTEGER PRIMARY KEY, message_id_header TEXT);
  CREATE TABLE messages (
    ROWID INTEGER PRIMARY KEY,
    message_id INTEGER NOT NULL,
    global_message_id INTEGER NOT NULL,
    sender INTEGER NOT NULL,
    subject_prefix TEXT,
    subject INTEGER NOT NULL,
    summary INTEGER,
    date_sent INTEGER NOT NULL,
    date_received INTEGER NOT NULL,
    mailbox INTEGER NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    flagged INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    conversation_id INTEGER NOT NULL
  );
  CREATE TABLE labels (message_id INTEGER NOT NULL, mailbox_id INTEGER NOT NULL);
  CREATE TABLE attachments (ROWID INTEGER PRIMARY KEY, message INTEGER NOT NULL, attachment_id TEXT, name TEXT);
  CREATE TABLE recipients (ROWID INTEGER PRIMARY KEY, message INTEGER NOT NULL, address INTEGER NOT NULL, type INTEGER NOT NULL, position INTEGER NOT NULL);

  CREATE INDEX messages_deleted_date_received_index ON messages (deleted, date_received);
  CREATE INDEX messages_mailbox_date_received_index ON messages (mailbox, date_received);
  CREATE INDEX messages_flagged_index ON messages (flagged);
  CREATE INDEX messages_conversation_id_index ON messages (conversation_id);
  CREATE INDEX messages_message_id_mailbox_index ON messages (message_id, mailbox);
  CREATE INDEX messages_global_message_id_mailbox_index ON messages (global_message_id, mailbox);
  CREATE INDEX messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
    ON messages (read, deleted, global_message_id, mailbox) WHERE read = 0 AND deleted = 0;
  CREATE INDEX messages_subject_index ON messages (subject);
  CREATE INDEX messages_sender_index ON messages (sender);
  CREATE INDEX labels_mailbox_message_index ON labels (mailbox_id, message_id);
  CREATE INDEX labels_message_mailbox_index ON labels (message_id, mailbox_id);
  CREATE INDEX attachments_message_index ON attachments (message);
  CREATE INDEX recipients_message_index ON recipients (message, type, position);
`;

function populateSyntheticStore(mailPath: string, searchPath: string): void {
  const tempMail = `${mailPath}.tmp.${process.pid}`;
  const tempSearch = `${searchPath}.tmp.${process.pid}`;
  NodeFs.rmSync(tempMail, { force: true });
  NodeFs.rmSync(tempSearch, { force: true });

  const db = new DatabaseSync(tempMail);
  try {
    db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;");
    db.exec(SCHEMA_SQL);
    db.exec("BEGIN");

    db.exec(`
      INSERT INTO properties (key, value) VALUES ('StoreUUID', 'PERF-STORE-UUID');
      INSERT INTO mailboxes (ROWID, url, total_count, unread_count, deleted_count, source) VALUES
        (1, 'imap://acct-imap/INBOX', 18000, 420, 0, NULL),
        (2, 'imap://acct-imap/Archive', 28000, 0, 0, NULL),
        (3, 'imap://acct-imap/Sent', 9000, 0, 0, NULL),
        (4, 'imap://acct-imap/Trash', 2000, 0, 0, NULL),
        (5, 'ews://acct-ews/Inbox', 12000, 210, 0, NULL),
        (6, 'ews://acct-ews/Archive', 12000, 0, 0, NULL),
        (7, 'ews://acct-ews/Sent%20Items', 5000, 0, 0, NULL),
        (8, 'imap://acct-gmail/%5BGmail%5D/All%20Mail', 30000, 300, 0, NULL),
        (9, 'imap://acct-gmail/INBOX', 12000, 300, 0, 8),
        (10, 'imap://acct-gmail/%5BGmail%5D/Sent%20Mail', 6000, 0, 0, 8);
    `);

    const insertSubject = db.prepare("INSERT INTO subjects (ROWID, subject) VALUES (?, ?)");
    for (let index = 1; index <= 2_000; index += 1) {
      let text = `Project update thread #${index}`;
      if (index % 250 === 0) text = `Lease renewal invoice #${index}`;
      else if (index % 40 === 0) text = `Weekly engineering digest #${index}`;
      insertSubject.run(index, text);
    }

    const insertAddress = db.prepare(
      "INSERT INTO addresses (ROWID, address, comment) VALUES (?, ?, ?)",
    );
    for (let index = 1; index <= 500; index += 1) {
      insertAddress.run(index, `sender${index}@example.com`, `Sender ${index}`);
    }

    const insertSummary = db.prepare("INSERT INTO summaries (ROWID, summary) VALUES (?, ?)");
    for (let index = 1; index <= 200; index += 1) {
      insertSummary.run(index, `Short preview snippet for synthetic thread group ${index}.`);
    }

    const insertGlobal = db.prepare(
      "INSERT INTO message_global_data (ROWID, message_id_header) VALUES (?, ?)",
    );
    const insertMessage = db.prepare(
      `INSERT INTO messages (
        ROWID, message_id, global_message_id, sender, subject_prefix, subject, summary,
        date_sent, date_received, mailbox, read, flagged, deleted, conversation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    const insertLabel = db.prepare("INSERT INTO labels (message_id, mailbox_id) VALUES (?, ?)");
    const insertRecipient = db.prepare(
      "INSERT INTO recipients (message, address, type, position) VALUES (?, ?, 0, 0)",
    );
    const insertAttachment = db.prepare(
      "INSERT INTO attachments (message, attachment_id, name) VALUES (?, ?, ?)",
    );

    const mailboxCycle = [1, 2, 2, 3, 5, 6, 7, 8, 8, 8];
    for (let rowId = 1; rowId <= MESSAGE_COUNT; rowId += 1) {
      const mailbox = rowId % 58 === 0 ? 4 : (mailboxCycle[rowId % mailboxCycle.length] ?? 1);
      const receivedAt = BASE_TIMESTAMP + rowId * 60;
      const conversationId = Math.floor((rowId - 1) / 2) + 1;
      const subjectId = (conversationId % 2_000) + 1;
      const senderId = (rowId % 500) + 1;
      const summaryId = (rowId % 200) + 1;
      const isRead = rowId > MESSAGE_COUNT - 1_500 && rowId % 3 === 0 ? 0 : 1;
      const isFlagged = rowId > MESSAGE_COUNT - 2_000 && rowId % 90 === 0 ? 1 : 0;
      const prefix = rowId % 2 === 0 ? "Re: " : "";

      insertGlobal.run(rowId, `<msg-${rowId}@example.com>`);
      insertMessage.run(
        rowId,
        rowId,
        rowId,
        senderId,
        prefix,
        subjectId,
        summaryId,
        receivedAt,
        receivedAt,
        mailbox,
        isRead,
        isFlagged,
        conversationId,
      );
      if (mailbox === 8) {
        if (rowId % 5 === 0) insertLabel.run(rowId, 9);
        else if (rowId % 5 === 1) insertLabel.run(rowId, 10);
      }
      if (mailbox === 3 || mailbox === 7 || (mailbox === 8 && rowId % 5 === 1)) {
        insertRecipient.run(rowId, ((rowId + 7) % 500) + 1);
      }
      if (rowId % 25 === 0) {
        insertAttachment.run(rowId, `att-${rowId}`, rowId % 100 === 0 ? "invite.ics" : "doc.pdf");
      }
    }

    db.exec("COMMIT");
    db.exec("ANALYZE");
  } finally {
    db.close();
  }

  const searchDb = new DatabaseSync(tempSearch);
  try {
    searchDb.exec(SEARCH_INDEX_SCHEMA);
  } finally {
    searchDb.close();
  }

  NodeFs.renameSync(tempMail, mailPath);
  NodeFs.renameSync(tempSearch, searchPath);
}

function openSyntheticStore(): { readonly store: OpenMailStore; readonly close: () => void } {
  const dir = NodePath.join(NodeOs.tmpdir(), `maildust-perf-store-${STORE_VERSION}`);
  NodeFs.mkdirSync(dir, { recursive: true });
  const mailPath = NodePath.join(dir, "Envelope Index");
  const searchPath = NodePath.join(dir, "search-index.sqlite");
  if (!NodeFs.existsSync(mailPath) || !NodeFs.existsSync(searchPath)) {
    populateSyntheticStore(mailPath, searchPath);
  }

  const mail = new DatabaseSync(mailPath, { readOnly: true });
  mail.exec(`ATTACH DATABASE '${searchPath.replaceAll("'", "''")}' AS search`);
  const searchWriter = new DatabaseSync(searchPath);
  const cache = new Map<string, StatementSync>();
  const store: OpenMailStore = {
    location: {
      versionRoot: dir,
      indexPath: mailPath,
      walPath: `${mailPath}-wal`,
      storeId: "PERF-STORE-UUID",
    },
    mail,
    searchWriter,
    hasListIdHash: false,
    statement: (sql: string) => {
      const cached = cache.get(sql);
      if (cached !== undefined) return cached;
      const prepared = mail.prepare(sql);
      cache.set(sql, prepared);
      return prepared;
    },
  };
  return {
    store,
    close: () => {
      mail.close();
      searchWriter.close();
    },
  };
}

function measureMedian(work: () => void, runs = BENCH_RUNS): number {
  work();
  const times: Array<number> = [];
  for (let index = 0; index < runs; index += 1) {
    const start = performance.now();
    work();
    times.push(performance.now() - start);
  }
  return median(times);
}

function buildSmallEmlxBytes(): Uint8Array {
  const boundary = "----maildust-small-boundary";
  const raw = [
    "From: Alice Rivera <alice@example.com>",
    "To: Dirk <dirk@example.com>",
    "Subject: Quarterly design sync",
    "Date: Thu, 10 Dec 2026 09:00:00 +0000",
    "Message-ID: <small-bench@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hi Dirk, here are the notes from our quarterly design sync.",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    "<div><p>Hi Dirk,</p><p>Here are the notes from our <strong>quarterly design sync</strong>.</p></div>",
    `--${boundary}--`,
    "",
  ].join("\r\n");
  return new TextEncoder().encode(raw);
}

function build10MbPdfEmlxBytes(): Uint8Array {
  const boundary = "----maildust-pdf-boundary";
  const header = [
    "From: Billing <billing@example.com>",
    "To: Dirk <dirk@example.com>",
    "Subject: Annual lease agreement (10 MB PDF)",
    "Date: Thu, 10 Dec 2026 09:00:00 +0000",
    "Message-ID: <pdf-10mb-bench@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Please find the 10 MB PDF agreement attached.</p>",
    `--${boundary}`,
    'Content-Type: application/pdf; name="lease-agreement.pdf"',
    'Content-Disposition: attachment; filename="lease-agreement.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "",
  ].join("\r\n");
  const line = `${"JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2c+PgplbmRvYmoK".padEnd(76, "A")}\r\n`;
  const targetBase64Bytes = Math.ceil((10 * 1024 * 1024 * 4) / 3);
  const repeats = Math.ceil(targetBase64Bytes / line.length);
  const footer = `\r\n--${boundary}--\r\n`;

  const encoder = new TextEncoder();
  const headBytes = encoder.encode(header);
  const lineBytes = encoder.encode(line);
  const footBytes = encoder.encode(footer);
  const out = new Uint8Array(headBytes.length + lineBytes.length * repeats + footBytes.length);
  out.set(headBytes, 0);
  let offset = headBytes.length;
  for (let index = 0; index < repeats; index += 1) {
    out.set(lineBytes, offset);
    offset += lineBytes.length;
  }
  out.set(footBytes, offset);
  return out;
}

function build40KbNewsletterHtml(): string {
  const card = `<table role="presentation" width="600" style="border-collapse:collapse;background:#ffffff;color:#1d1d1f">
    <tr><td style="padding:16px 20px;font-family:Helvetica,Arial,sans-serif">
      <h2 style="margin:0 0 8px;font-size:18px">Engineering release notes</h2>
      <p style="margin:0 0 12px;line-height:1.5">Latency dropped across inbox paging, lazy MIME parsing, and HTML sanitisation with <a href="https://maildust.stoff.dev">full details</a>.</p>
      <img src="https://example.com/chart.png" width="560" height="240" alt="Chart" onclick="alert(1)">
    </td></tr></table>`;
  const sections = Array.from({ length: 70 }, () => card).join("\n");
  return `<!doctype html><html><head><style>body{margin:0;background:#f5f5f7}a{color:#0066cc}</style><script>evil()</script></head><body>${sections}</body></html>`;
}

/** Benchmarks Maildust's real SQLite queries, query plans, lazy MIME parser, and HTML sanitiser. */
export function runStoreSuite(): SuiteOutput {
  const startedAt = performance.now();
  const { store, close } = openSyntheticStore();
  try {
    const schemaValid = hasSupportedSchema(store.mail);
    const catalog = readCatalog(store);

    const executedSql: Array<string> = [];
    const tracedStore: OpenMailStore = {
      ...store,
      statement: (sql: string) => {
        executedSql.push(sql);
        return store.statement(sql);
      },
    };

    const inboxPage = listConversationPage(
      tracedStore,
      catalog,
      { _tag: "place", role: "inbox" },
      { after: null, limit: 100 },
    );
    const settledPage = listConversationPage(
      tracedStore,
      catalog,
      { _tag: "place", role: "archive" },
      { after: null, limit: 100 },
    );
    const sentPage = listConversationPage(
      tracedStore,
      catalog,
      { _tag: "place", role: "sent" },
      { after: null, limit: 100 },
    );

    const fullMessageScans: Array<string> = [];
    for (const sql of new Set(executedSql)) {
      if (!sql.trimStart().startsWith("SELECT")) continue;
      const planRows = store.mail.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as ReadonlyArray<{
        readonly detail?: string;
      }>;
      const hasFullScan = planRows.some((row) => /\bSCAN messages\b/i.test(row.detail ?? ""));
      if (hasFullScan) fullMessageScans.push(sql.replace(/\s+/g, " ").slice(0, 120));
    }

    const unifiedInbox100Ms = measureMedian(() => {
      listConversationPage(
        store,
        catalog,
        { _tag: "place", role: "inbox" },
        { after: null, limit: 100 },
      );
    });

    const settledPage100Ms = measureMedian(() => {
      listConversationPage(
        store,
        catalog,
        { _tag: "place", role: "archive" },
        { after: null, limit: 100 },
      );
    });

    const sentPage100Ms = measureMedian(() => {
      listConversationPage(
        store,
        catalog,
        { _tag: "place", role: "sent" },
        { after: null, limit: 100 },
      );
    });

    let searchHits = 0;
    const subjectSearchMs = measureMedian(() => {
      const page = searchConversationPage(
        store,
        catalog,
        { query: "lease renewal", fields: ["subject"], scope: undefined },
        { after: null, limit: 50 },
      );
      searchHits = page.conversations.length;
    });

    const smallBytes = buildSmallEmlxBytes();
    const readSmallEmlxMs = measureMedian(() => {
      parseMimeMessage(smallBytes);
    }, 25);

    const pdfBytes = build10MbPdfEmlxBytes();
    let pdfStayLazy = false;
    const lazyMime10MbPdfMs = measureMedian(() => {
      const parsed = parseMimeMessage(pdfBytes);
      const attachment = parsed.attachments[0];
      pdfStayLazy =
        attachment !== undefined &&
        attachment.transferEncoding === "base64" &&
        attachment.rawBody.buffer === pdfBytes.buffer &&
        attachment.estimatedSize >= 9 * 1024 * 1024;
    }, 7);

    const html40Kb = build40KbNewsletterHtml();
    let sanitizedClean = false;
    const sanitize40KbHtmlMs = measureMedian(() => {
      const clean = sanitizeMessageHtml(html40Kb, { inlineImages: new Map() });
      sanitizedClean =
        clean !== null &&
        clean.length > 1000 &&
        !clean.includes("<script") &&
        !clean.includes("onclick");
    }, 7);

    const samples: ReadonlyArray<MetricSample> = [
      {
        id: "store.unifiedInbox100Ms",
        group: "store",
        value: roundMetric(unifiedInbox100Ms, "ms"),
        unit: "ms",
        detail: `${inboxPage.conversations.length} threads`,
      },
      {
        id: "store.settledPage100Ms",
        group: "store",
        value: roundMetric(settledPage100Ms, "ms"),
        unit: "ms",
        detail: `${settledPage.conversations.length} threads`,
      },
      {
        id: "store.sentPage100Ms",
        group: "store",
        value: roundMetric(sentPage100Ms, "ms"),
        unit: "ms",
        detail: `${sentPage.conversations.length} threads`,
      },
      {
        id: "store.subjectSearchMs",
        group: "store",
        value: roundMetric(subjectSearchMs, "ms"),
        unit: "ms",
        detail: `${searchHits} hits across ${MESSAGE_COUNT.toLocaleString()} msgs`,
      },
      {
        id: "store.readSmallEmlxMs",
        group: "store",
        value: roundMetric(readSmallEmlxMs, "ms"),
        unit: "ms",
      },
      {
        id: "store.lazyMime10MbPdfMs",
        group: "store",
        value: roundMetric(lazyMime10MbPdfMs, "ms"),
        unit: "ms",
      },
      {
        id: "store.sanitize40KbHtmlMs",
        group: "store",
        value: roundMetric(sanitize40KbHtmlMs, "ms"),
        unit: "ms",
      },
    ];

    const checks: ReadonlyArray<MetricCheck> = [
      {
        id: "store.schemaSupported",
        group: "store",
        passed: schemaValid,
        detail: schemaValid
          ? "Synthetic 116k store passes hasSupportedSchema"
          : "Schema check failed",
      },
      {
        id: "store.noFullMessageScans",
        group: "store",
        passed: fullMessageScans.length === 0,
        detail:
          fullMessageScans.length === 0
            ? "All paging queries use indexes (0 full SCAN messages)"
            : `Full table SCAN detected: ${fullMessageScans.join(" | ")}`,
      },
      {
        id: "store.lazyPdfStaysSlice",
        group: "store",
        passed: pdfStayLazy,
        detail: pdfStayLazy
          ? "10 MB PDF attachment stayed lazy (zero upfront base64 decode)"
          : "10 MB PDF attachment was eagerly decoded during MIME parse",
      },
      {
        id: "store.htmlSanitized",
        group: "store",
        passed: sanitizedClean,
        detail: sanitizedClean
          ? "Sanitised HTML strips scripts and event handlers"
          : "Sanitised HTML failed to strip scripts/handlers or returned empty output",
      },
      {
        id: "store.queriesReturnPages",
        group: "store",
        passed: inboxPage.conversations.length === 100 && searchHits > 0,
        detail:
          inboxPage.conversations.length === 100 && searchHits > 0
            ? `Inbox returned ${inboxPage.conversations.length} threads and search returned ${searchHits} hits`
            : `Unexpected query counts (inbox=${inboxPage.conversations.length}, searchHits=${searchHits})`,
      },
    ];

    return {
      samples,
      checks,
      durationMs: performance.now() - startedAt,
    };
  } finally {
    close();
  }
}
