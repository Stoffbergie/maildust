// @effect-diagnostics nodeBuiltinImport:off -- Handles use Node's crypto for SHA-256 digests and node:sqlite for compact lazy persistence.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";

import {
  AccountId,
  AttachmentId,
  ConversationId,
  MailboxId,
  MessageKey,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const REAL_DB_NAME = "local-handles.sqlite";
const SAMPLE_DB_NAME = "local-handles-sample.sqlite";
const REAL_LEGACY_FILE_NAME = "local-handles.ndjson";
const SAMPLE_LEGACY_FILE_NAME = "local-handles-sample.ndjson";
const OWNER_ONLY = 0o600;
const KEPT_ENTRIES = 50_000;
const HOT_CACHE_LIMIT = 2_000;
const PRUNE_EVERY_WRITES = 5_000;
const BUSY_TIMEOUT_MILLIS = 2_000;
const HANDLE_LENGTH = 10;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const MAX_CONVERSATION_KEYS = 10;
const MAX_MERGED_KEYS = 30;

const HANDLES_SCHEMA = `
CREATE TABLE IF NOT EXISTS handles (
  handle TEXT PRIMARY KEY,
  entry TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS handles_updated_at_index ON handles(updated_at);
`;

/** What a handle stands for, enough to find it again after a move or a resync. */
export const HandleEntry = Schema.Union([
  Schema.Struct({
    handle: Schema.String,
    kind: Schema.Literal("message"),
    accountId: AccountId,
    key: MessageKey,
  }),
  Schema.Struct({
    handle: Schema.String,
    kind: Schema.Literal("conversation"),
    conversationId: ConversationId,
    keys: Schema.Array(MessageKey),
  }),
  Schema.Struct({
    handle: Schema.String,
    kind: Schema.Literal("attachment"),
    accountId: AccountId,
    key: MessageKey,
    attachmentId: AttachmentId,
  }),
  Schema.Struct({
    handle: Schema.String,
    kind: Schema.Literal("mailbox"),
    accountId: AccountId,
    mailboxId: MailboxId,
  }),
]);
export type HandleEntry = typeof HandleEntry.Type;

const EntryLine = Schema.fromJsonString(HandleEntry);
const decodeLine = Schema.decodeUnknownOption(EntryLine);
const encodeLine = Schema.encodeSync(EntryLine);

function digest(prefix: string, parts: ReadonlyArray<string>): string {
  const bytes = NodeCrypto.createHash("sha256").update(parts.join("\u0000")).digest();
  let handle = prefix;
  for (let index = 0; index < HANDLE_LENGTH; index += 1) {
    handle += BASE32.charAt((bytes[index] ?? 0) % BASE32.length);
  }
  return handle;
}

/**
 * A known conversation entry with the keys another view of it brings, newest first, or the known
 * entry itself when it already holds them. Two connections that see different accounts of one
 * conversation then both find it again.
 */
function withKeysOf(known: HandleEntry, seen: HandleEntry): HandleEntry {
  if (known.kind !== "conversation" || seen.kind !== "conversation") return known;
  const keys = new Set(known.keys);
  if (seen.keys.every((key) => keys.has(key))) return known;
  const merged = [...new Set([...seen.keys, ...known.keys])].slice(0, MAX_MERGED_KEYS);
  return { ...known, keys: merged };
}

export function messageEntry(message: {
  readonly accountId: AccountId;
  readonly key: MessageKey;
}): HandleEntry {
  return {
    handle: digest("m", [message.accountId, message.key]),
    kind: "message",
    accountId: message.accountId,
    key: message.key,
  };
}

export function conversationEntry(conversation: {
  readonly conversationId: ConversationId;
  readonly keys: ReadonlyArray<MessageKey>;
}): HandleEntry {
  return {
    handle: digest("c", [conversation.conversationId]),
    kind: "conversation",
    conversationId: conversation.conversationId,
    keys: conversation.keys.slice(0, MAX_CONVERSATION_KEYS),
  };
}

export function attachmentEntry(attachment: {
  readonly accountId: AccountId;
  readonly key: MessageKey;
  readonly attachmentId: AttachmentId;
}): HandleEntry {
  return {
    handle: digest("a", [attachment.accountId, attachment.key, attachment.attachmentId]),
    kind: "attachment",
    ...attachment,
  };
}

export function mailboxEntry(mailbox: {
  readonly accountId: AccountId;
  readonly id: MailboxId;
}): HandleEntry {
  return {
    handle: digest("b", [mailbox.id]),
    kind: "mailbox",
    accountId: mailbox.accountId,
    mailboxId: mailbox.id,
  };
}

interface HandleStore {
  readonly database: DatabaseSync;
  readonly select: StatementSync;
  readonly upsert: StatementSync;
  readonly count: StatementSync;
  readonly prune: StatementSync;
}

function enforceOwnerOnly(path: string): void {
  if (NodeFS.existsSync(path)) NodeFS.chmodSync(path, OWNER_ONLY);
}

function pruneExcess(store: Pick<HandleStore, "count" | "prune">): void {
  const row = store.count.get();
  const total = typeof row?.["total"] === "number" ? row["total"] : 0;
  if (total > KEPT_ENTRIES) {
    store.prune.run(total - KEPT_ENTRIES);
  }
}

function openHandleStore(
  directory: string,
  dbPath: string,
  legacyPath: string,
  nowMillis: number,
): HandleStore {
  NodeFS.mkdirSync(directory, { recursive: true });
  const fd = NodeFS.openSync(dbPath, "a", OWNER_ONLY);
  NodeFS.closeSync(fd);
  NodeFS.chmodSync(dbPath, OWNER_ONLY);
  const database = new DatabaseSync(dbPath, { timeout: BUSY_TIMEOUT_MILLIS });
  try {
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    database.exec(HANDLES_SCHEMA);
    enforceOwnerOnly(`${dbPath}-wal`);
    enforceOwnerOnly(`${dbPath}-shm`);
    const select = database.prepare("SELECT entry FROM handles WHERE handle = ?");
    const upsert = database.prepare(
      "INSERT OR REPLACE INTO handles (handle, entry, updated_at) VALUES (?, ?, ?)",
    );
    const count = database.prepare("SELECT count(*) AS total FROM handles");
    const prune = database.prepare(
      "DELETE FROM handles WHERE handle IN (SELECT handle FROM handles ORDER BY updated_at ASC LIMIT ?)",
    );
    const versionRow = database.prepare("PRAGMA user_version").get();
    const schemaVersion =
      typeof versionRow?.["user_version"] === "number" ? versionRow["user_version"] : 0;
    if (schemaVersion < 1) {
      const migrated = new Map<string, HandleEntry>();
      if (NodeFS.existsSync(legacyPath)) {
        const lines = NodeFS.readFileSync(legacyPath, "utf8")
          .split("\n")
          .filter((line) => line !== "");
        for (const line of lines.slice(-KEPT_ENTRIES)) {
          const entry = decodeLine(line);
          if (Option.isSome(entry)) migrated.set(entry.value.handle, entry.value);
        }
      }
      let timestamp = nowMillis - migrated.size;
      database.exec("BEGIN");
      try {
        for (const entry of migrated.values()) {
          timestamp += 1;
          upsert.run(entry.handle, encodeLine(entry), timestamp);
        }
        database.exec("PRAGMA user_version = 1");
        database.exec("COMMIT");
      } catch (cause) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw cause;
      }
    }
    pruneExcess({ count, prune });
    return { database, select, upsert, count, prune };
  } catch (cause) {
    if (database.isOpen) database.close();
    throw cause;
  }
}

/**
 * Short names for conversations, messages, attachments and mailboxes. A handle is a digest of what identifies
 * the item, so the same item always gets the same handle; the table only maps it back, and is
 * kept on disk in a compact SQLite store opened lazily on first use.
 */
export class LocalHandles extends Context.Service<
  LocalHandles,
  {
    /** Remembers these entries so their handles resolve later. Returns their handles. */
    readonly remember: (
      entries: ReadonlyArray<HandleEntry>,
    ) => Effect.Effect<ReadonlyArray<string>>;
    readonly lookup: (handle: string) => Effect.Effect<HandleEntry | undefined>;
  }
>()("@maildust/server/localAccess/LocalHandles") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const isFake = config.adapters.store === "fake";
  const dbPath = `${directory}/${isFake ? SAMPLE_DB_NAME : REAL_DB_NAME}`;
  const legacyPath = `${directory}/${isFake ? SAMPLE_LEGACY_FILE_NAME : REAL_LEGACY_FILE_NAME}`;

  const hotCache = new Map<string, HandleEntry>();
  const inFlight = new Map<string, HandleEntry>();
  const pending = yield* Queue.unbounded<ReadonlyArray<HandleEntry>>();
  let store: HandleStore | null = null;
  let storeFailed = false;
  let writesSincePrune = 0;

  function cacheGet(handle: string): HandleEntry | undefined {
    const found = hotCache.get(handle);
    if (found === undefined) return undefined;
    hotCache.delete(handle);
    hotCache.set(handle, found);
    return found;
  }

  function cacheSet(entry: HandleEntry): void {
    hotCache.delete(entry.handle);
    hotCache.set(entry.handle, entry);
    for (const oldest of hotCache.keys()) {
      if (hotCache.size <= HOT_CACHE_LIMIT) break;
      hotCache.delete(oldest);
    }
  }

  const ensureStore = Effect.fn("LocalHandles.ensureStore")(function* (nowMillis: number) {
    if (store !== null) return store;
    if (storeFailed) return null;
    const opened = yield* Effect.try({
      try: () => openHandleStore(directory, dbPath, legacyPath, nowMillis),
      catch: () => undefined,
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning("Handles store could not be opened.").pipe(Effect.as(null)),
      ),
    );
    if (opened === null) {
      storeFailed = true;
      return null;
    }
    store = opened;
    return opened;
  });

  const readStored = Effect.fn("LocalHandles.readStored")(function* (
    handle: string,
    nowMillis: number,
  ) {
    const queued = inFlight.get(handle);
    if (queued !== undefined) return queued;
    const cached = cacheGet(handle);
    if (cached !== undefined) return cached;
    const handleStore = yield* ensureStore(nowMillis);
    if (handleStore === null) return undefined;
    const row = yield* Effect.try({
      try: () => handleStore.select.get(handle),
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (row === undefined || typeof row["entry"] !== "string") return undefined;
    const decoded = decodeLine(row["entry"]);
    if (Option.isNone(decoded)) return undefined;
    cacheSet(decoded.value);
    return decoded.value;
  });

  const persistBatch = Effect.fn("LocalHandles.persistBatch")(function* (
    batch: ReadonlyArray<HandleEntry>,
  ) {
    if (batch.length === 0) return;
    const now = yield* Clock.currentTimeMillis;
    const handleStore = yield* ensureStore(now);
    if (handleStore === null) return;
    yield* Effect.try({
      try: () => {
        handleStore.database.exec("BEGIN");
        try {
          for (const entry of batch) {
            handleStore.upsert.run(entry.handle, encodeLine(entry), now);
          }
          writesSincePrune += batch.length;
          if (writesSincePrune >= PRUNE_EVERY_WRITES) {
            writesSincePrune = 0;
            pruneExcess(handleStore);
          }
          handleStore.database.exec("COMMIT");
          enforceOwnerOnly(`${dbPath}-wal`);
          enforceOwnerOnly(`${dbPath}-shm`);
          for (const entry of batch) {
            if (inFlight.get(entry.handle) === entry) inFlight.delete(entry.handle);
          }
        } catch (cause) {
          if (handleStore.database.isTransaction) handleStore.database.exec("ROLLBACK");
          throw cause;
        }
      },
      catch: () => undefined,
    }).pipe(Effect.catch(() => Effect.logWarning("Handles could not be saved.")));
  }, Effect.uninterruptible);

  yield* Effect.addFinalizer(() =>
    Queue.clear(pending).pipe(
      Effect.flatMap((left) => persistBatch(left.flat())),
      Effect.andThen(
        Effect.sync(() => {
          if (store !== null && store.database.isOpen) store.database.close();
          store = null;
        }),
      ),
    ),
  );
  yield* Effect.forkScoped(Effect.forever(Queue.take(pending).pipe(Effect.flatMap(persistBatch))));

  const remember = Effect.fn("LocalHandles.remember")(function* (
    batch: ReadonlyArray<HandleEntry>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const unique = new Map(batch.map((entry) => [entry.handle, entry]));
    const fresh: Array<HandleEntry> = [];
    for (const entry of unique.values()) {
      const known = yield* readStored(entry.handle, now);
      if (known === undefined) {
        fresh.push(entry);
        continue;
      }
      const merged = withKeysOf(known, entry);
      if (merged !== known) fresh.push(merged);
    }
    if (fresh.length > 0) {
      for (const entry of fresh) {
        inFlight.set(entry.handle, entry);
        cacheSet(entry);
      }
      yield* Queue.offer(pending, fresh);
    }
    return batch.map((entry) => entry.handle);
  });

  return LocalHandles.of({
    remember,
    lookup: Effect.fn("LocalHandles.lookup")(function* (handle: string) {
      const now = yield* Clock.currentTimeMillis;
      return yield* readStored(handle, now);
    }),
  });
});

export const layer = Layer.effect(LocalHandles, make);
