// @effect-diagnostics nodeBuiltinImport:off -- Apple Mail's index is SQLite and node:sqlite reads it without a native build.
import { DatabaseSync, type StatementSync } from "node:sqlite";

import {
  MailStoreUnavailableError,
  type MailStoreUnavailableReason,
  type StoreAccess,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { inspectSchema, SEARCH_INDEX_SCHEMA, stripMissingIndexHints } from "./mailStoreSchema.ts";

const INDEX_FILE_NAME = "Envelope Index";
const SEARCH_INDEX_FILE_NAME = "search-index.sqlite";
const REOPEN_INTERVAL_MILLIS = 5_000;
const BUSY_TIMEOUT_MILLIS = 2_000;
const MAX_CACHED_STATEMENTS = 500;

export interface MailStoreLocation {
  /** `~/Library/Mail/V<N>`, holding one folder per account. */
  readonly versionRoot: string;
  readonly indexPath: string;
  readonly walPath: string;
  /** The index's UUID, which names the store folder inside every mailbox folder. */
  readonly storeId: string;
}

export interface OpenMailStore {
  readonly location: MailStoreLocation;
  /** Apple Mail's index opened read-only, with Maildust's search index attached as `search`. */
  readonly mail: DatabaseSync;
  /** Maildust's own search index, the only database Maildust writes. */
  readonly searchWriter: DatabaseSync;
  /** Whether Apple Mail's `messages` table exposes the optional `list_id_hash` column. */
  readonly hasListIdHash: boolean;
  /** A prepared statement on `mail`, prepared once per distinct SQL text. */
  readonly statement: (sql: string) => StatementSync;
}

type StoreState =
  | { readonly _tag: "open"; readonly store: OpenMailStore }
  | {
      readonly _tag: "unavailable";
      readonly reason: MailStoreUnavailableReason;
      readonly checkedAtMillis: number;
    };

/** Owns the connections to Apple Mail's index and to Maildust's search index. */
export class MailStoreDatabase extends Context.Service<
  MailStoreDatabase,
  {
    readonly access: Effect.Effect<StoreAccess>;
    /** Runs synchronous work against the open store. Thrown database errors fail as unreadable. */
    readonly use: <A>(
      work: (store: OpenMailStore) => A,
    ) => Effect.Effect<A, MailStoreUnavailableError>;
    /** Runs the effect inside one read transaction on Apple Mail's index, one at a time. */
    readonly readTransaction: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | MailStoreUnavailableError, R>;
  }
>()("@maildust/server/store/MailStoreDatabase") {}

/** A query that threw. Only the SQLite result code is logged; the cause may quote message data. */
class StoreQueryError extends Schema.TaggedError<StoreQueryError>()("StoreQueryError", {
  sqliteCode: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `A query on Apple Mail's store failed with ${this.sqliteCode}.`;
  }
}

function sqliteCodeOf(cause: unknown): string {
  if (typeof cause !== "object" || cause === null) return "unknown";
  if ("errstr" in cause && typeof cause.errstr === "string") return cause.errstr;
  if ("code" in cause && typeof cause.code === "string") return cause.code;
  return "unknown";
}

function unavailable(reason: MailStoreUnavailableReason) {
  return new MailStoreUnavailableError({ reason });
}

function reasonForDirectoryError(error: PlatformError.PlatformError): MailStoreUnavailableReason {
  if (error.reason._tag === "PermissionDenied") return "fullDiskAccessRequired";
  if (error.reason._tag === "NotFound") return "notFound";
  return "unreadable";
}

function versionNumber(name: string): number | null {
  const match = /^V(\d+)$/.exec(name);
  if (match === null) return null;
  return Number(match[1]);
}

function makeStatementCache(database: DatabaseSync, availableIndexes: ReadonlySet<string>) {
  const statements = new Map<string, StatementSync>();
  return (sql: string) => {
    const cached = statements.get(sql);
    if (cached !== undefined) return cached;
    if (statements.size >= MAX_CACHED_STATEMENTS) statements.clear();
    const prepared = database.prepare(stripMissingIndexHints(sql, availableIndexes));
    statements.set(sql, prepared);
    return prepared;
  };
}

function closeQuietly(database: DatabaseSync | undefined) {
  if (database === undefined || !database.isOpen) return;
  database.close();
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const mailRoot = `${home}/Library/Mail`;
  const searchIndexDirectory = `${home}/Library/Application Support/Maildust`;

  const locate = Effect.fn("MailStoreDatabase.locate")(function* () {
    const entries = yield* fileSystem
      .readDirectory(mailRoot)
      .pipe(Effect.mapError((error) => unavailable(reasonForDirectoryError(error))));
    const versions = entries
      .map((name) => ({ name, version: versionNumber(name) }))
      .filter((entry) => entry.version !== null)
      .sort((left, right) => (right.version ?? 0) - (left.version ?? 0));
    for (const entry of versions) {
      const versionRoot = `${mailRoot}/${entry.name}`;
      const indexPath = `${versionRoot}/MailData/${INDEX_FILE_NAME}`;
      const exists = yield* fileSystem
        .exists(indexPath)
        .pipe(Effect.mapError((error) => unavailable(reasonForDirectoryError(error))));
      if (exists) return { versionRoot, indexPath, walPath: `${indexPath}-wal` };
    }
    return yield* unavailable("notFound");
  });

  const openSearchWriter = Effect.fn("MailStoreDatabase.openSearchWriter")(function* () {
    yield* fileSystem
      .makeDirectory(searchIndexDirectory, { recursive: true })
      .pipe(Effect.mapError(() => unavailable("unreadable")));
    const path = `${searchIndexDirectory}/${SEARCH_INDEX_FILE_NAME}`;
    const writer = yield* Effect.try({
      try: () => {
        const database = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MILLIS });
        database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
        database.exec(SEARCH_INDEX_SCHEMA);
        return database;
      },
      catch: () => unavailable("unreadable"),
    });
    return { writer, path };
  });

  const open = Effect.fn("MailStoreDatabase.open")(function* () {
    const found = yield* locate();
    const mail = yield* Effect.try({
      try: () =>
        new DatabaseSync(found.indexPath, { readOnly: true, timeout: BUSY_TIMEOUT_MILLIS }),
      catch: () => unavailable("unreadable"),
    });
    const inspection = yield* Effect.try({
      try: () => inspectSchema(mail),
      catch: () => unavailable("unreadable"),
    }).pipe(Effect.tapError(() => Effect.sync(() => closeQuietly(mail))));
    if (!inspection.supported) {
      yield* Effect.logWarning("Apple Mail's store schema is missing required columns", {
        missingColumns: inspection.missingColumns,
      });
      closeQuietly(mail);
      return yield* unavailable("unsupportedSchema");
    }
    const storeId = yield* Effect.try({
      try: () => {
        const row = mail.prepare("SELECT value FROM properties WHERE key = 'UUID'").get();
        return typeof row?.value === "string" ? row.value : null;
      },
      catch: () => unavailable("unreadable"),
    }).pipe(Effect.tapError(() => Effect.sync(() => closeQuietly(mail))));
    if (storeId === null) {
      closeQuietly(mail);
      return yield* unavailable("unsupportedSchema");
    }
    if (inspection.missingIndexes.length > 0) {
      yield* Effect.logInfo("Apple Mail's store omits optional indexes; falling back to planner", {
        missingIndexes: inspection.missingIndexes,
      });
    }
    const search = yield* openSearchWriter().pipe(
      Effect.tapError(() => Effect.sync(() => closeQuietly(mail))),
    );
    yield* Effect.try({
      try: () => mail.prepare("ATTACH DATABASE ? AS search").run(search.path),
      catch: () => unavailable("unreadable"),
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          closeQuietly(mail);
          closeQuietly(search.writer);
        }),
      ),
    );
    const store: OpenMailStore = {
      location: { ...found, storeId },
      mail,
      searchWriter: search.writer,
      hasListIdHash: inspection.hasListIdHash,
      statement: makeStatementCache(mail, inspection.availableIndexes),
    };
    return store;
  });

  const state = yield* Ref.make<StoreState>({
    _tag: "unavailable",
    reason: "notFound",
    checkedAtMillis: Number.NEGATIVE_INFINITY,
  });
  const opening = yield* Semaphore.make(1);
  const transactions = yield* Semaphore.make(1);

  const current = opening.withPermits(1)(
    Effect.gen(function* () {
      const known = yield* Ref.get(state);
      const now = yield* Clock.currentTimeMillis;
      if (known._tag === "open") return known;
      if (now - known.checkedAtMillis < REOPEN_INTERVAL_MILLIS) return known;
      const next: StoreState = yield* open().pipe(
        Effect.map((store): StoreState => ({ _tag: "open", store })),
        Effect.catchTags({
          MailStoreUnavailableError: (error) =>
            Effect.succeed<StoreState>({
              _tag: "unavailable",
              reason: error.reason,
              checkedAtMillis: now,
            }),
        }),
      );
      if (next._tag === "unavailable" && known.reason !== next.reason) {
        yield* Effect.logWarning("Apple Mail's store is not readable", { reason: next.reason });
      }
      if (next._tag === "open") {
        yield* Effect.logInfo("Opened Apple Mail's store read-only");
      }
      yield* Ref.set(state, next);
      return next;
    }),
  );

  yield* Effect.addFinalizer(() =>
    Ref.get(state).pipe(
      Effect.map((known) => {
        if (known._tag !== "open") return;
        closeQuietly(known.store.mail);
        closeQuietly(known.store.searchWriter);
      }),
    ),
  );

  const use = <A>(work: (store: OpenMailStore) => A) =>
    Effect.flatMap(current, (known) => {
      if (known._tag === "unavailable") return Effect.fail(unavailable(known.reason));
      return Effect.try({
        try: () => work(known.store),
        catch: (cause) => new StoreQueryError({ sqliteCode: sqliteCodeOf(cause), cause }),
      }).pipe(
        Effect.catchTags({
          StoreQueryError: (error) =>
            Effect.logWarning("A query on Apple Mail's store failed", {
              sqliteCode: error.sqliteCode,
            }).pipe(Effect.andThen(Effect.fail(unavailable("unreadable")))),
        }),
      );
    });

  const readTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    transactions.withPermits(1)(
      Effect.acquireUseRelease(
        use((store) => {
          store.mail.exec("BEGIN");
          return store;
        }),
        () => effect,
        (store) =>
          Effect.sync(() => {
            if (store.mail.isTransaction) store.mail.exec("COMMIT");
          }),
      ),
    );

  return MailStoreDatabase.of({
    access: Effect.map(current, (known): StoreAccess => {
      if (known._tag === "open") return { _tag: "readable" };
      return { _tag: "unavailable", reason: known.reason };
    }),
    use,
    readTransaction,
  });
});

export const layer = Layer.effect(MailStoreDatabase, make);
