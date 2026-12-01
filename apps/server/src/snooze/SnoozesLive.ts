import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MAX_SNOOZE_KEYS,
  type MailChange,
  type MessageKey,
  type SnoozeInput,
  type SnoozeTarget,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { resolveEntries } from "./snoozeRows.ts";
import { type SnoozeEntry, SnoozeEntry as SnoozeEntrySchema, Snoozes, hasNewMail } from "./Snoozes.ts";

const REAL_FILE_NAME = "snoozed.json";
const SAMPLE_FILE_NAME = "snoozed-sample.json";
const MAX_ENTRIES = 5_000;
/** The longest the waker sleeps before looking at the clock again, so a Mac asleep past a time wakes it soon after. */
const LONGEST_SLEEP_MILLIS = 15_000;
const RETURNED_KEPT_MILLIS = 30 * 24 * 3_600_000;
const UNIFIED_INBOX = { _tag: "unifiedInbox" } as const;

const BookFile = Schema.Struct({ entries: Schema.Array(SnoozeEntrySchema) });
const BookJson = Schema.fromJsonString(BookFile);
const decodeBook = Schema.decodeUnknownEffect(BookJson);
const encodeBook = Schema.encodeEffect(BookJson);

function isoAt(millis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(millis));
}

function overlaps(entry: SnoozeEntry, keys: ReadonlySet<MessageKey>): boolean {
  return entry.keys.some((key) => keys.has(key));
}

function keysOf(targets: ReadonlyArray<SnoozeTarget>): ReadonlySet<MessageKey> {
  return new Set(targets.flatMap((target) => target.keys));
}

/** What a command makes of the book, at `nowMillis`. */
function applyCommand(
  entries: ReadonlyArray<SnoozeEntry>,
  input: SnoozeInput,
  nowMillis: number,
): ReadonlyArray<SnoozeEntry> {
  const touched = keysOf(input.targets);
  const command = input.command;
  switch (command._tag) {
    case "snooze": {
      const kept = entries.filter((entry) => !overlaps(entry, touched));
      const added = input.targets.map(
        (target): SnoozeEntry => ({
          keys: [...new Set(target.keys)].slice(0, MAX_SNOOZE_KEYS),
          conversationId: target.conversationId,
          state: "snoozed",
          wakeAt: command.wakeAt,
          reason: command.reason,
          snoozedAt: isoAt(nowMillis),
        }),
      );
      return [...kept, ...added].slice(-MAX_ENTRIES);
    }
    case "cancel":
      return entries.filter((entry) => !overlaps(entry, touched));
    case "wake":
      return entries.map((entry) => {
        if (entry.state !== "snoozed" || !overlaps(entry, touched)) return entry;
        return { ...entry, state: "returned", wakeAt: isoAt(nowMillis) };
      });
    case "dismiss":
      return entries.filter((entry) => entry.state !== "returned" || !overlaps(entry, touched));
  }
}

function needsReconcile(change: MailChange): boolean {
  if (change._tag === "resync") return true;
  if (change._tag !== "changed") return false;
  return change.messageIds.length > 0 || change.removedMessageIds.length > 0;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Mailbridge`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const loaded = yield* fileSystem.readFileString(path).pipe(
    Effect.flatMap((text) => decodeBook(text)),
    Effect.map((file) => file.entries),
    Effect.orElseSucceed((): ReadonlyArray<SnoozeEntry> => []),
  );
  const book = yield* Ref.make<ReadonlyArray<SnoozeEntry>>(loaded);
  const changes = yield* Semaphore.make(1);
  const rescheduled = yield* Queue.sliding<void>(1);

  const save = Effect.gen(function* () {
    const text = yield* encodeBook({ entries: yield* Ref.get(book) });
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    const temporary = `${path}.tmp`;
    yield* fileSystem.writeFileString(temporary, text);
    yield* fileSystem.rename(temporary, path);
  }).pipe(Effect.catch(() => Effect.logWarning("The snooze book could not be saved.")));

  /** Replaces the book, saves it and tells clients, when anything changed. */
  const commit = Effect.fn("Snoozes.commit")(function* (
    next: ReadonlyArray<SnoozeEntry>,
    touchedKeys: ReadonlyArray<MessageKey>,
  ) {
    const previous = yield* Ref.get(book);
    if (previous === next) return;
    yield* Ref.set(book, next);
    yield* save;
    yield* watcher.announce([...new Set(touchedKeys)]);
    yield* Queue.offer(rescheduled, undefined);
  });

  const wakeDue = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const entries = yield* Ref.get(book);
    const due = entries.filter(
      (entry) => entry.state === "snoozed" && Date.parse(entry.wakeAt) <= now,
    );
    const stale = entries.filter(
      (entry) =>
        entry.state === "returned" && now - Date.parse(entry.wakeAt) > RETURNED_KEPT_MILLIS,
    );
    if (due.length === 0 && stale.length === 0) return;
    const resolved = yield* resolveEntries(due, UNIFIED_INBOX);
    const gone = new Set<SnoozeEntry>(stale);
    const returned = new Set<SnoozeEntry>();
    for (const { entry, rows } of resolved) {
      if (rows.length === 0) gone.add(entry);
      else returned.add(entry);
    }
    const next = entries.flatMap((entry): ReadonlyArray<SnoozeEntry> => {
      if (gone.has(entry)) return [];
      if (returned.has(entry)) return [{ ...entry, state: "returned" }];
      return [entry];
    });
    yield* commit(
      next,
      [...due, ...stale].flatMap((entry) => entry.keys),
    );
  }).pipe(changes.withPermits(1));

  const reconcile = Effect.gen(function* () {
    const entries = yield* Ref.get(book);
    if (entries.length === 0) return;
    const resolved = yield* resolveEntries(entries, UNIFIED_INBOX);
    const dropped = new Set<SnoozeEntry>();
    for (const { entry, rows } of resolved) {
      const leftInbox = entry.state === "returned" && rows.length === 0;
      const gotNewMail = rows.some((row) => hasNewMail(entry, row));
      if (leftInbox || gotNewMail) dropped.add(entry);
    }
    if (dropped.size === 0) return;
    yield* commit(
      entries.filter((entry) => !dropped.has(entry)),
      [...dropped].flatMap((entry) => entry.keys),
    );
  }).pipe(changes.withPermits(1));

  const quietly = <E, R>(effect: Effect.Effect<void, E, R>) =>
    effect.pipe(Effect.catch(() => Effect.logWarning("A snooze check could not read the store.")));

  const untilNextWake = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const soonest = (yield* Ref.get(book))
      .filter((entry) => entry.state === "snoozed")
      .reduce((earliest, entry) => Math.min(earliest, Date.parse(entry.wakeAt)), Infinity);
    const delay = Math.max(0, Math.min(soonest - now, LONGEST_SLEEP_MILLIS));
    yield* Queue.take(rescheduled).pipe(
      Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void }),
    );
  });

  yield* quietly(wakeDue).pipe(
    Effect.andThen(untilNextWake),
    Effect.forever,
    Effect.forkScoped,
  );

  yield* watcher.changes.pipe(
    Stream.filter(needsReconcile),
    Stream.runForEach(() => quietly(reconcile)),
    Effect.forkScoped,
  );

  return Snoozes.of({
    entries: Ref.get(book),
    apply: Effect.fn("Snoozes.apply")(function* (input) {
      const now = yield* Clock.currentTimeMillis;
      const entries = yield* Ref.get(book);
      yield* commit(
        applyCommand(entries, input, now),
        input.targets.flatMap((target) => target.keys),
      );
    }, changes.withPermits(1)),
  });
});

/** Snoozes kept in Mailbridge's application support folder; the made-up mailbox keeps its own file. */
export const layer = Layer.effect(Snoozes, make).pipe(Layer.provide(NodeServices.layer));
