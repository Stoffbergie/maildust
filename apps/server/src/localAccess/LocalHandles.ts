// @effect-diagnostics nodeBuiltinImport:off -- Handles are SHA-256 digests from Node's crypto.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AccountId,
  AttachmentId,
  ConversationId,
  MailboxId,
  MessageKey,
} from "@maildust/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

const REAL_FILE_NAME = "local-handles.ndjson";
const SAMPLE_FILE_NAME = "local-handles-sample.ndjson";
const OWNER_ONLY = 0o600;
const KEPT_ENTRIES = 50_000;
const HANDLE_LENGTH = 10;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const MAX_CONVERSATION_KEYS = 10;
const MAX_MERGED_KEYS = 30;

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

/**
 * Short names for conversations, messages, attachments and mailboxes. A handle is a digest of what identifies
 * the item, so the same item always gets the same handle; the table only maps it back, and is
 * kept on disk so handles outlive a restart.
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
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const lines = yield* fileSystem.readFileString(path).pipe(
    Effect.map((text) => text.split("\n").filter((line) => line !== "")),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const entries = new Map<string, HandleEntry>();
  for (const line of lines.slice(-KEPT_ENTRIES)) {
    const entry = decodeLine(line);
    if (Option.isSome(entry)) entries.set(entry.value.handle, entry.value);
  }
  const pending = yield* Queue.unbounded<ReadonlyArray<HandleEntry>>();
  let directoryReady = false;
  const ensureDirectory = Effect.fn("LocalHandles.ensureDirectory")(function* () {
    if (directoryReady) return;
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    directoryReady = true;
  });
  const append = Effect.fn("LocalHandles.append")(
    function* (batch: ReadonlyArray<HandleEntry>) {
      yield* ensureDirectory();
      const text = batch.map((entry) => `${encodeLine(entry)}\n`).join("");
      yield* fileSystem.writeFileString(path, text, { flag: "a", mode: OWNER_ONLY });
    },
    Effect.catch(() => Effect.logWarning("Handles could not be saved.")),
  );
  const rewrite = Effect.fn("LocalHandles.rewrite")(
    function* () {
      yield* ensureDirectory();
      const text = [...entries.values()].map((entry) => `${encodeLine(entry)}\n`).join("");
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text, { mode: OWNER_ONLY });
      yield* fileSystem.chmod(temporary, OWNER_ONLY);
      yield* fileSystem.rename(temporary, path);
    },
    Effect.catch(() => Effect.logWarning("Handles could not be saved.")),
  );

  let linesOnDisk = lines.length;
  if (linesOnDisk > KEPT_ENTRIES) {
    yield* rewrite();
    linesOnDisk = entries.size;
  }

  const persistBatch = Effect.fn("LocalHandles.persistBatch")(function* (
    batch: ReadonlyArray<HandleEntry>,
  ) {
    if (batch.length === 0) return;
    if (linesOnDisk + batch.length > KEPT_ENTRIES * 2) {
      yield* rewrite();
      linesOnDisk = entries.size;
      return;
    }
    yield* append(batch);
    linesOnDisk += batch.length;
  }, Effect.uninterruptible);

  yield* Effect.addFinalizer(() =>
    Queue.clear(pending).pipe(Effect.flatMap((left) => persistBatch(left.flat()))),
  );
  yield* Effect.forkScoped(Effect.forever(Queue.take(pending).pipe(Effect.flatMap(persistBatch))));

  const remember = Effect.fn("LocalHandles.remember")(function* (
    batch: ReadonlyArray<HandleEntry>,
  ) {
    const unique = new Map(batch.map((entry) => [entry.handle, entry]));
    const fresh = [...unique.values()].flatMap((entry) => {
      const known = entries.get(entry.handle);
      if (known === undefined) return [entry];
      const merged = withKeysOf(known, entry);
      return merged === known ? [] : [merged];
    });
    if (fresh.length > 0) {
      for (const entry of fresh) entries.set(entry.handle, entry);
      for (const oldest of entries.keys()) {
        if (entries.size <= KEPT_ENTRIES) break;
        entries.delete(oldest);
      }
      yield* Queue.offer(pending, fresh);
    }
    return batch.map((entry) => entry.handle);
  });

  return LocalHandles.of({
    remember,
    lookup: Effect.fn("LocalHandles.lookup")((handle: string) =>
      Effect.succeed(entries.get(handle)),
    ),
  });
});

export const layer = Layer.effect(LocalHandles, make).pipe(Layer.provide(NodeServices.layer));
