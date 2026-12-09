import type { SearchIndexStatus } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import {
  messageDataDirectory,
  parseMessageBytes,
  plainTextOf,
  readMessageFile,
} from "./emlxMessage.ts";
import { readCatalog } from "./mailboxCatalog.ts";
import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { idsParameter, makeSnippet, numberColumn, type SqlRow } from "./messageRows.ts";

const BATCH_SIZE = 25;
const MAX_INDEXED_CHARACTERS = 100_000;
const MAX_IMMEDIATE_MESSAGES = 50;
const MIN_PAUSE_BETWEEN_BATCHES_MILLIS = 2;
const UNAVAILABLE_STATUS: SearchIndexStatus = { state: "unavailable", indexed: 0, total: 0 };
const BATCHES_PER_PROGRESS_COUNT = 20;
const SWEEP_INTERVAL = Duration.hours(2);
const UNAVAILABLE_RETRY = Duration.seconds(10);
const LONGEST_MISSING_BACKOFF_MILLIS = 24 * 3_600_000;
const MISSING_BACKOFF_MILLIS = [
  10 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  LONGEST_MISSING_BACKOFF_MILLIS,
];

/** What the search index knows about a message's body. */
const DocumentState = {
  fileMissing: 0,
  indexed: 1,
  unparseable: 2,
} as const;
type DocumentState = (typeof DocumentState)[keyof typeof DocumentState];

interface PendingMessage {
  readonly rowId: number;
  readonly globalId: number;
  readonly mailboxRowId: number;
  readonly receivedAt: number;
}

interface MissingRetry {
  readonly attempts: number;
  readonly nextAtMillis: number;
}

interface IndexedDocument {
  readonly globalId: number;
  readonly state: DocumentState;
  readonly snippet: string;
  readonly body: string | null;
}

/**
 * Keeps Maildust's full-text index of message bodies, in its application support folder.
 * Builds newest first in the background so search returns correct partial results while it runs.
 */
export class SearchIndexer extends Context.Service<
  SearchIndexer,
  {
    /**
     * Indexes these messages now, ahead of the background build, so new mail is searchable.
     * Returns the ones whose message file Mail has not written yet.
     */
    readonly indexNow: (rowIds: ReadonlyArray<number>) => Effect.Effect<ReadonlyArray<number>>;
    /** How far the background build is. */
    readonly status: Effect.Effect<SearchIndexStatus>;
    /** Starts a background pass soon, for changes too large to index immediately. */
    readonly requestSweep: Effect.Effect<void>;
  }
>()("@maildust/server/store/SearchIndexer") {}

const PENDING_COLUMNS =
  "m.ROWID AS rowId, m.global_message_id AS globalId, m.mailbox AS mailboxRowId, m.date_received AS receivedAt";

const NOT_YET_INDEXED = `NOT EXISTS (
  SELECT 1 FROM search.documents d WHERE d.global_id = m.global_message_id AND d.state != ${DocumentState.fileMissing}
)`;

function toPending(row: SqlRow): PendingMessage {
  return {
    rowId: numberColumn(row, "rowId"),
    globalId: numberColumn(row, "globalId"),
    mailboxRowId: numberColumn(row, "mailboxRowId"),
    receivedAt: numberColumn(row, "receivedAt"),
  };
}

/**
 * Deletes from a contentless FTS5 table write tombstone pages whose row ids exceed 2^53, and
 * node:sqlite throws when it reports such a last insert row id as a number. Big integers avoid it.
 */
function writerStatement(store: OpenMailStore, sql: string) {
  const statement = store.searchWriter.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

function missingBackoffMillis(attempts: number) {
  const step = Math.min(attempts - 1, MISSING_BACKOFF_MILLIS.length - 1);
  return MISSING_BACKOFF_MILLIS[step] ?? LONGEST_MISSING_BACKOFF_MILLIS;
}

function inTransaction(store: OpenMailStore, work: () => void) {
  store.searchWriter.exec("BEGIN");
  try {
    work();
    store.searchWriter.exec("COMMIT");
  } catch (error) {
    store.searchWriter.exec("ROLLBACK");
    throw error;
  }
}

const make = Effect.gen(function* () {
  const database = yield* MailStoreDatabase.MailStoreDatabase;
  const fileSystem = yield* FileSystem.FileSystem;
  const writes = yield* Semaphore.make(1);
  const progress = yield* Ref.make<SearchIndexStatus>({ state: "building", indexed: 0, total: 0 });
  const missingRetry = new Map<number, MissingRetry>();
  const sweepRequests = yield* Queue.sliding<void>(1);
  const requestSweep = Queue.offer(sweepRequests, undefined).pipe(Effect.asVoid);

  const isDueForRetry = (globalId: number, now: number) => {
    const entry = missingRetry.get(globalId);
    if (entry === undefined) return true;
    return now >= entry.nextAtMillis;
  };

  const recordMissing = (globalId: number, now: number) => {
    const attempts = (missingRetry.get(globalId)?.attempts ?? 0) + 1;
    missingRetry.set(globalId, { attempts, nextAtMillis: now + missingBackoffMillis(attempts) });
  };

  const countProgress = (state: SearchIndexStatus["state"]) =>
    database
      .use((store) => {
        const total = store
          .statement(
            "SELECT count(*) AS n FROM messages INDEXED BY messages_deleted_date_received_index WHERE deleted = 0",
          )
          .get();
        const indexed = store
          .statement(
            `SELECT count(*) AS n FROM search.documents WHERE state != ${DocumentState.fileMissing}`,
          )
          .get();
        const totalCount = total === undefined ? 0 : numberColumn(total, "n");
        const indexedCount = indexed === undefined ? 0 : numberColumn(indexed, "n");
        const status: SearchIndexStatus = {
          state,
          indexed: Math.min(indexedCount, totalCount),
          total: totalCount,
        };
        return status;
      })
      .pipe(Effect.flatMap((status) => Ref.set(progress, status)));

  const readDocument = Effect.fn("SearchIndexer.readDocument")(function* (message: PendingMessage) {
    const located = yield* database.use((store) => {
      const mailbox = readCatalog(store).byRowId.get(message.mailboxRowId);
      if (mailbox === undefined) return null;
      return messageDataDirectory(store.location, mailbox, message.rowId);
    });
    if (located === null) {
      const missingMailbox: IndexedDocument = {
        globalId: message.globalId,
        state: DocumentState.unparseable,
        snippet: "",
        body: null,
      };
      return missingMailbox;
    }
    const file = yield* readMessageFile(located, message.rowId).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
    if (file === null) {
      const missingFile: IndexedDocument = {
        globalId: message.globalId,
        state: DocumentState.fileMissing,
        snippet: "",
        body: null,
      };
      return missingFile;
    }
    return yield* parseMessageBytes(file.raw).pipe(
      Effect.map((mail): IndexedDocument => {
        const text = plainTextOf(mail).slice(0, MAX_INDEXED_CHARACTERS);
        return {
          globalId: message.globalId,
          state: DocumentState.indexed,
          snippet: makeSnippet(text),
          body: text,
        };
      }),
      Effect.catchTags({
        MessageParseError: () =>
          Effect.succeed<IndexedDocument>({
            globalId: message.globalId,
            state: DocumentState.unparseable,
            snippet: "",
            body: null,
          }),
      }),
    );
  });

  const writeDocuments = (documents: ReadonlyArray<IndexedDocument>) =>
    writes.withPermits(1)(
      database.use((store) => {
        const readState = writerStatement(store, "SELECT state FROM documents WHERE global_id = ?");
        const changed = documents.filter((document) => {
          if (document.state !== DocumentState.fileMissing) return true;
          const existing = readState.get(document.globalId);
          if (existing === undefined) return true;
          return Number(existing.state) !== DocumentState.fileMissing;
        });
        if (changed.length === 0) return;
        const upsertDocument = writerStatement(
          store,
          "INSERT OR REPLACE INTO documents (global_id, state, snippet) VALUES (?, ?, ?)",
        );
        const removeBody = writerStatement(store, "DELETE FROM bodies WHERE rowid = ?");
        const insertBody = writerStatement(store, "INSERT INTO bodies (rowid, body) VALUES (?, ?)");
        inTransaction(store, () => {
          for (const document of changed) {
            upsertDocument.run(document.globalId, document.state, document.snippet);
            removeBody.run(document.globalId);
            if (document.body !== null && document.body !== "")
              insertBody.run(document.globalId, document.body);
          }
        });
      }),
    );

  const indexMessages = Effect.fn("SearchIndexer.indexMessages")(function* (
    messages: ReadonlyArray<PendingMessage>,
  ) {
    const documents: Array<IndexedDocument> = [];
    const withoutFile: Array<number> = [];
    for (const message of messages) {
      const document = yield* readDocument(message).pipe(
        Effect.catchDefect(() =>
          Effect.logWarning("A message could not be read for the search index.").pipe(
            Effect.as<IndexedDocument>({
              globalId: message.globalId,
              state: DocumentState.unparseable,
              snippet: "",
              body: null,
            }),
          ),
        ),
      );
      documents.push(document);
      if (document.state === DocumentState.fileMissing) {
        withoutFile.push(message.rowId);
      } else {
        missingRetry.delete(document.globalId);
      }
      yield* Effect.yieldNow;
    }
    if (documents.length > 0) yield* writeDocuments(documents);
    return withoutFile;
  });

  const nextBatch = (after: PendingMessage | null) =>
    database.use((store) => {
      const keyset = after === null ? "" : "AND (m.date_received, m.ROWID) < (?, ?)";
      const params = after === null ? [] : [after.receivedAt, after.rowId];
      return store
        .statement(
          `SELECT ${PENDING_COLUMNS} FROM messages m INDEXED BY messages_deleted_date_received_index
           WHERE m.deleted = 0 ${keyset} AND ${NOT_YET_INDEXED}
           ORDER BY m.date_received DESC, m.ROWID DESC LIMIT ${BATCH_SIZE}`,
        )
        .all(...params)
        .map(toPending);
    });

  const removeOrphans = database.use((store) => {
    const orphans = store
      .statement(
        `SELECT d.global_id AS globalId FROM search.documents d WHERE NOT EXISTS (
           SELECT 1 FROM messages m INDEXED BY messages_global_message_id_mailbox_index WHERE m.global_message_id = d.global_id
         )`,
      )
      .all()
      .map((row) => numberColumn(row, "globalId"));
    if (orphans.length === 0) return 0;
    const removeDocument = writerStatement(store, "DELETE FROM documents WHERE global_id = ?");
    const removeBody = writerStatement(store, "DELETE FROM bodies WHERE rowid = ?");
    inTransaction(store, () => {
      for (const globalId of orphans) {
        removeDocument.run(globalId);
        removeBody.run(globalId);
      }
    });
    for (const globalId of orphans) missingRetry.delete(globalId);
    return orphans.length;
  });

  /**
   * One sweep, newest first. After each batch it rests as long as the batch took, so a first build
   * of a large mailbox uses at most about half of one core.
   */
  const runPass = Effect.fn("SearchIndexer.runPass")(function* (options: {
    readonly pruneOrphans: boolean;
  }) {
    const startedAt = yield* Clock.currentTimeMillis;
    const previous = yield* Ref.get(progress);
    yield* countProgress(previous.state === "ready" ? "ready" : "building");
    let after: PendingMessage | null = null;
    let indexed = 0;
    let batches = 0;
    while (true) {
      const batchStartedAt = yield* Clock.currentTimeMillis;
      const batch: ReadonlyArray<PendingMessage> = yield* nextBatch(after);
      const last = batch.at(-1);
      if (last === undefined) break;
      const now = yield* Clock.currentTimeMillis;
      const due = batch.filter((message) => isDueForRetry(message.globalId, now));
      const withoutFile = new Set(yield* indexMessages(due));
      for (const message of due) {
        if (withoutFile.has(message.rowId)) recordMissing(message.globalId, now);
      }
      indexed += due.length - withoutFile.size;
      batches += 1;
      after = last;
      if (batches % BATCHES_PER_PROGRESS_COUNT === 0 && indexed > 0) {
        yield* countProgress("building");
      }
      const batchMillis = (yield* Clock.currentTimeMillis) - batchStartedAt;
      yield* Effect.sleep(Duration.millis(Math.max(MIN_PAUSE_BETWEEN_BATCHES_MILLIS, batchMillis)));
    }
    let removed = 0;
    if (options.pruneOrphans) removed = yield* writes.withPermits(1)(removeOrphans);
    yield* countProgress("ready");
    const finishedAt = yield* Clock.currentTimeMillis;
    if (indexed > 0 || removed > 0) {
      yield* Effect.logInfo("Search index pass finished", {
        indexed,
        removed,
        seconds: Math.round((finishedAt - startedAt) / 1000),
      });
    }
  });

  let onDemand = false;
  const sweepStep = Effect.gen(function* () {
    yield* Queue.clear(sweepRequests);
    yield* runPass({ pruneOrphans: !onDemand });
    onDemand = yield* Queue.take(sweepRequests).pipe(
      Effect.as(true),
      Effect.timeoutOrElse({ duration: SWEEP_INTERVAL, orElse: () => Effect.succeed(false) }),
    );
  });

  yield* sweepStep.pipe(
    Effect.catchTags({
      MailStoreUnavailableError: () =>
        Effect.sync(() => {
          onDemand = false;
        }).pipe(
          Effect.andThen(Ref.set(progress, UNAVAILABLE_STATUS)),
          Effect.andThen(Effect.sleep(UNAVAILABLE_RETRY)),
        ),
    }),
    Effect.forever,
    Effect.forkScoped,
  );

  const indexNow = Effect.fn("SearchIndexer.indexNow")(function* (rowIds: ReadonlyArray<number>) {
    if (rowIds.length === 0) return [];
    const pending = yield* database.use((store) =>
      store
        .statement(
          `SELECT ${PENDING_COLUMNS} FROM messages m
           WHERE m.ROWID IN (SELECT value FROM json_each(?)) AND m.deleted = 0 AND ${NOT_YET_INDEXED}`,
        )
        .all(idsParameter(rowIds.slice(0, MAX_IMMEDIATE_MESSAGES)))
        .map(toPending),
    );
    const withoutFile = yield* indexMessages(pending);
    if (rowIds.length > MAX_IMMEDIATE_MESSAGES) yield* requestSweep;
    return withoutFile;
  });

  return SearchIndexer.of({
    status: Ref.get(progress),
    requestSweep,
    indexNow: Effect.fn("SearchIndexer.indexNowIfReadable")((rowIds: ReadonlyArray<number>) =>
      indexNow(rowIds).pipe(
        Effect.catchTags({ MailStoreUnavailableError: () => Effect.succeed([]) }),
      ),
    ),
  });
});

export const layer = Layer.effect(SearchIndexer, make);
