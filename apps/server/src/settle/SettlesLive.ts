import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  ConversationId,
  MessageActionInput,
  MessageActionResult,
  MessageKey,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { type SettleEntry, SettleEntry as SettleEntrySchema, Settles } from "./Settles.ts";

const REAL_FILE_NAME = "settled.json";
const SAMPLE_FILE_NAME = "settled-sample.json";
const MAX_ENTRIES = 5_000;

const BookJson = Schema.fromJsonString(Schema.Struct({ entries: Schema.Array(SettleEntrySchema) }));
const decodeBook = Schema.decodeUnknownEffect(BookJson);
const encodeBook = Schema.encodeEffect(BookJson);

const ACTION_WINDOW_MILLIS = 10 * 60_000;

interface ActionTiming {
  readonly startedAtMillis: number;
  readonly nowMillis: number;
  readonly lastStartedAt: ReadonlyMap<MessageKey, number>;
}

function bookOutcomes(input: MessageActionInput, result: MessageActionResult) {
  const action = input.action._tag;
  if (action !== "archive" && action !== "trash" && action !== "move") return [];
  return result.outcomes.flatMap((outcome) => {
    if (outcome._tag !== "applied") return [];
    const toWhereItWas =
      input.action._tag === "move" && input.action.mailboxId === outcome.ref.mailboxId;
    return toWhereItWas ? [] : [outcome];
  });
}

function afterAction(
  entries: ReadonlyArray<SettleEntry>,
  input: MessageActionInput,
  result: MessageActionResult,
  timing: ActionTiming,
): ReadonlyArray<SettleEntry> {
  const moved = new Set<MessageKey>();
  const settled = new Map<ConversationId, Array<MessageKey>>();
  for (const outcome of bookOutcomes(input, result)) {
    const key = outcome.ref.key;
    const lastStarted = timing.lastStartedAt.get(key) ?? Number.NEGATIVE_INFINITY;
    if (lastStarted > timing.startedAtMillis) continue;
    moved.add(key);
    if (input.action._tag !== "archive" || outcome.message === null) continue;
    const keys = settled.get(outcome.message.conversationId) ?? [];
    keys.push(key);
    settled.set(outcome.message.conversationId, keys);
  }
  const kept: Array<SettleEntry> = [];
  let changed = settled.size > 0;
  for (const entry of entries) {
    const keys = entry.keys.filter((key) => !moved.has(key));
    if (keys.length === entry.keys.length) {
      kept.push(entry);
      continue;
    }
    changed = true;
    if (keys.length > 0) kept.push({ ...entry, keys });
  }
  if (!changed) return entries;
  const newestRecorded = Math.max(0, ...entries.map((entry) => Date.parse(entry.settledAt)));
  const newestAdded = Math.max(timing.nowMillis, newestRecorded + settled.size);
  const added = [...settled].map(([conversationId, keys], index): SettleEntry => ({
    keys,
    conversationId,
    settledAt: DateTime.formatIso(DateTime.makeUnsafe(newestAdded - index)),
  }));
  return [...kept, ...added].slice(-MAX_ENTRIES);
}

function hasTimes(entries: ReadonlyArray<SettleEntry>): boolean {
  return entries.every((entry) => Number.isFinite(Date.parse(entry.settledAt)));
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const read = exists
    ? yield* fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeBook(text)),
        Effect.flatMap((file) =>
          hasTimes(file.entries) ? Effect.succeed(file.entries) : Effect.fail("badTime" as const),
        ),
        Effect.result,
      )
    : null;
  let loaded: ReadonlyArray<SettleEntry> = [];
  let writable = true;
  if (read !== null && read._tag === "Success") loaded = read.success;
  if (read !== null && read._tag === "Failure") {
    const setAside = `${path}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* fileSystem.rename(path, setAside).pipe(Effect.result);
    writable = moved._tag === "Success";
    yield* Effect.logWarning(
      writable
        ? `The settle book could not be read; it was set aside as ${setAside}.`
        : "The settle book could not be read or set aside; settles will not be saved over it.",
    );
  }
  const book = yield* Ref.make<ReadonlyArray<SettleEntry>>(loaded);
  const changes = yield* Semaphore.make(1);
  const lastStartedAt = new Map<MessageKey, number>();

  const save = Effect.fn("Settles.save")(function* (entries: ReadonlyArray<SettleEntry>) {
    const text = yield* encodeBook({ entries });
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    const temporary = `${path}.tmp`;
    yield* fileSystem.writeFileString(temporary, text);
    yield* fileSystem.rename(temporary, path);
  });

  return Settles.of({
    entries: Ref.get(book),
    note: Effect.fn("Settles.note")(
      function* (input, result, startedAtMillis) {
        const nowMillis = yield* Clock.currentTimeMillis;
        const entries = yield* Ref.get(book);
        const next = afterAction(entries, input, result, {
          startedAtMillis,
          nowMillis,
          lastStartedAt,
        });
        for (const outcome of bookOutcomes(input, result)) {
          const known = lastStartedAt.get(outcome.ref.key) ?? Number.NEGATIVE_INFINITY;
          lastStartedAt.set(outcome.ref.key, Math.max(known, startedAtMillis));
        }
        for (const [key, startedAt] of lastStartedAt) {
          if (startedAt < nowMillis - ACTION_WINDOW_MILLIS) lastStartedAt.delete(key);
        }
        if (next === entries) return;
        yield* Ref.set(book, next);
        yield* watcher.announce(bookOutcomes(input, result).map((outcome) => outcome.ref.key));
        if (writable) yield* save(next);
      },
      (effect) =>
        effect.pipe(
          Effect.catch(() => Effect.logWarning("The settle book could not be saved.")),
          changes.withPermits(1),
        ),
    ),
  });
});

/** Settles kept in Maildust's application support folder; the made-up mailbox keeps its own file. */
export const layer = Layer.effect(Settles, make).pipe(Layer.provide(NodeServices.layer));
