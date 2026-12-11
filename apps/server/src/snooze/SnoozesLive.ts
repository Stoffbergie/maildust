import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  SnoozeRefusedError,
  type ConversationSummary,
  type MailChange,
  type MessageKey,
  type SnoozeInput,
  type SnoozeTarget,
} from "@maildust/contracts";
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
import {
  type ThreadEvent,
  holdAfter,
  holdAfterAbsenceCheck,
  isBack,
  isHeldBack,
  saysItIsBack,
  transition,
} from "@maildust/shared/threadStatus";

import * as ServerConfig from "../config.ts";
import { InboxStart } from "../inboxStart/InboxStart.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { resolveEntries } from "./snoozeRows.ts";
import {
  type SnoozeEntry,
  SnoozeEntry as SnoozeEntrySchema,
  Snoozes,
  afterMail,
  entryFor,
  hasNewMail,
  isSameEntry,
} from "./Snoozes.ts";

const REAL_FILE_NAME = "snoozed.json";
const SAMPLE_FILE_NAME = "snoozed-sample.json";
const MAX_ENTRIES = 5_000;
/** The longest the waker sleeps before looking at the clock again, so a Mac asleep past a time wakes it soon after. */
const LONGEST_SLEEP_MILLIS = 60_000;
/** How long a returned conversation says it is back when it is not opened. */
const RETURNED_LABEL_MILLIS = 30 * 24 * 3_600_000;
/** How often threads that are back are looked for in the inboxes, to forget those gone too long. */
const ABSENCE_CHECK_MILLIS = 24 * 3_600_000;
/** A wake check that could not read the store or save is tried again after this, doubling to a minute. */
const FIRST_RETRY_MILLIS = 1_000;
const LONGEST_RETRY_MILLIS = 60_000;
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

/** Each touched entry once the event happened to it; the rest as they are. */
function applyToTouched(
  entries: ReadonlyArray<SnoozeEntry>,
  touched: ReadonlySet<MessageKey>,
  event: ThreadEvent,
): ReadonlyArray<SnoozeEntry> {
  return entries.flatMap((entry) => {
    if (!overlaps(entry, touched)) return [entry];
    const next = holdAfter(entry, event);
    return next === null ? [] : [next];
  });
}

/**
 * What a command makes of the book, at `nowMillis`. A snoozed target keeps `recordedKeys`: its
 * inbox messages' keys at the moment it was snoozed.
 */
function applyCommand(
  entries: ReadonlyArray<SnoozeEntry>,
  input: SnoozeInput,
  nowMillis: number,
  recordedKeys: ReadonlyArray<ReadonlyArray<MessageKey>>,
): ReadonlyArray<SnoozeEntry> {
  const touched = keysOf(input.targets);
  const command = input.command;
  const at = isoAt(nowMillis);
  switch (command._tag) {
    case "snooze": {
      const kept = entries.filter((entry) => !overlaps(entry, touched));
      const added = input.targets.flatMap((target, index): ReadonlyArray<SnoozeEntry> => {
        const targetKeys = new Set(target.keys);
        const replaced = entries.find((entry) => overlaps(entry, targetKeys)) ?? null;
        const change = transition(replaced, {
          _tag: "snoozedByOwner",
          wakeAt: command.wakeAt,
          reason: command.reason,
          at,
          keys: recordedKeys[index] ?? target.keys,
        });
        if (change._tag === "forget") return [];
        if (change._tag === "unchanged") return replaced === null ? [] : [replaced];
        return [{ conversationId: target.conversationId, ...change.hold }];
      });
      return [...kept, ...added].slice(-MAX_ENTRIES);
    }
    case "cancel":
      return applyToTouched(entries, touched, { _tag: "undoneByOwner" });
    case "wake":
      return applyToTouched(entries, touched, { _tag: "wokenByOwner", at });
    case "dismiss":
      return applyToTouched(entries, touched, { _tag: "openedByOwner" });
    case "clear":
      return applyToTouched(entries, touched, { _tag: "clearedByOwner" });
  }
}

/** How long to wait after the given number of failed wake checks in a row. */
function retryDelay(failures: number): number {
  return Math.min(LONGEST_RETRY_MILLIS, FIRST_RETRY_MILLIS * 2 ** Math.max(0, failures - 1));
}

const NOT_SAVED = new SnoozeRefusedError({ reason: "notSaved" });

function needsReconcile(change: MailChange): boolean {
  if (change._tag === "resync") return true;
  if (change._tag !== "changed") return false;
  return change.messageIds.length > 0 || change.removedMessageIds.length > 0;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const store = yield* MailStore.MailStore;
  const inboxStart = yield* InboxStart;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const read = exists
    ? yield* fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeBook(text)),
        Effect.map((file) => file.entries),
        Effect.result,
      )
    : null;
  let loaded: ReadonlyArray<SnoozeEntry> = [];
  let writable = true;
  if (read !== null && read._tag === "Success") loaded = read.success;
  if (read !== null && read._tag === "Failure") {
    const setAside = `${path}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* fileSystem.rename(path, setAside).pipe(Effect.result);
    if (moved._tag === "Success") {
      yield* Effect.logWarning(
        `The snooze book could not be read; it was set aside as ${setAside}.`,
      );
    } else {
      writable = false;
      yield* Effect.logError(
        "The snooze book could not be read or set aside; snoozes will not be saved over it.",
      );
    }
  }
  const book = yield* Ref.make<ReadonlyArray<SnoozeEntry>>(loaded);
  const changes = yield* Semaphore.make(1);
  const rescheduled = yield* Queue.sliding<void>(1);

  const save = Effect.fn("Snoozes.save")(function* (entries: ReadonlyArray<SnoozeEntry>) {
    if (!writable) return yield* NOT_SAVED;
    yield* Effect.gen(function* () {
      const text = yield* encodeBook({ entries });
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text);
      yield* fileSystem.rename(temporary, path);
    }).pipe(
      Effect.tapError(() => Effect.logWarning("The snooze book could not be saved.")),
      Effect.mapError(() => NOT_SAVED),
    );
  });

  /** Saves the next book, then puts it in place without telling clients; nothing changes when saving fails. */
  const replaceBook = Effect.fn("Snoozes.replaceBook")(function* (
    next: ReadonlyArray<SnoozeEntry>,
  ) {
    yield* save(next);
    yield* Ref.set(book, next);
  });

  /** Saves the next book, then puts it in place and tells clients; nothing changes when saving fails. */
  const commit = Effect.fn("Snoozes.commit")(function* (
    next: ReadonlyArray<SnoozeEntry>,
    touchedKeys: ReadonlyArray<MessageKey>,
  ) {
    yield* replaceBook(next);
    yield* watcher.announce([...new Set(touchedKeys)]);
    yield* Queue.offer(rescheduled, undefined);
  });

  /** When a message arrived, by its key; null when it is no longer found. */
  const receivedAtOf = Effect.fn("Snoozes.receivedAtOf")(function* (key: MessageKey) {
    const copies = yield* store.findMessagesByKey(key);
    const copy = copies[0];
    return copy === undefined ? null : Date.parse(copy.receivedAt);
  });

  /**
   * The row's message keys the owner had seen when they snoozed: those read, and those no newer
   * than the newest message they were shown, so an unread reply that arrived after their list was
   * read still counts as new. Messages below the newest shown one in the inbox are older by
   * order; only unread ones above it are looked up.
   */
  const keysSeenIn = Effect.fn("Snoozes.keysSeenIn")(function* (
    row: ConversationSummary,
    target: SnoozeTarget,
  ) {
    const shown = new Set(target.keys);
    const newestShownIndex = row.members.findIndex((member) => shown.has(member.key));
    const splitAt = newestShownIndex === -1 ? row.members.length : newestShownIndex;
    const olderKeys = row.members.slice(splitAt).map((member) => member.key);
    const newerMembers = row.members.slice(0, splitAt);
    const readNewer = newerMembers.filter((member) => member.isRead).map((member) => member.key);
    const unreadNewer = newerMembers.filter((member) => !member.isRead);
    if (unreadNewer.length === 0) return [...readNewer, ...olderKeys];
    let newestShownAt: number | null = null;
    for (const key of target.keys) {
      const receivedAt = yield* receivedAtOf(key);
      if (receivedAt !== null && (newestShownAt === null || receivedAt > newestShownAt)) {
        newestShownAt = receivedAt;
      }
    }
    if (newestShownAt === null) return [...readNewer, ...olderKeys];
    const seenUnread: Array<MessageKey> = [];
    for (const member of unreadNewer) {
      const receivedAt = yield* receivedAtOf(member.key);
      if (receivedAt !== null && receivedAt <= newestShownAt) seenUnread.push(member.key);
    }
    return [...readNewer, ...seenUnread, ...olderKeys];
  });

  /**
   * Each target's inbox messages' keys now, newest first, or a refusal when one is in no inbox.
   * Follow-up reminders (`noReply`) also apply to sent or settled threads outside the inbox.
   */
  const inboxKeysOf = Effect.fn("Snoozes.inboxKeysOf")(function* (
    targets: ReadonlyArray<SnoozeTarget>,
    allowOutsideInbox: boolean,
  ) {
    const groups = yield* store.conversationIdsForKeys(targets.map((target) => target.keys));
    const rows = yield* store.conversationsByIds(UNIFIED_INBOX, [...new Set(groups.flat())]).pipe(
      Effect.catchTags({
        AccountNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationSummary>>([]),
        MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationSummary>>([]),
        InvalidCursorError: () => Effect.succeed<ReadonlyArray<ConversationSummary>>([]),
      }),
    );
    const byId = new Map(rows.map((row) => [row.conversationId, row]));
    const recorded: Array<ReadonlyArray<MessageKey>> = [];
    for (const [index, target] of targets.entries()) {
      const found = (groups[index] ?? []).flatMap((conversationId) => {
        const row = byId.get(conversationId);
        return row === undefined ? [] : [row];
      });
      if (found.length === 0) {
        if (!allowOutsideInbox) return yield* new SnoozeRefusedError({ reason: "notInInbox" });
        recorded.push(target.keys);
        continue;
      }
      if (allowOutsideInbox) {
        const allInboxKeys = found.flatMap((row) => row.members.map((member) => member.key));
        recorded.push([...allInboxKeys, ...target.keys]);
        continue;
      }
      const seen = yield* Effect.forEach(found, (row) => keysSeenIn(row, target));
      recorded.push([...seen.flat(), ...target.keys]);
    }
    return recorded;
  });

  const wakeDue = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const entries = yield* Ref.get(book);
    const due = entries.filter(
      (entry) => isHeldBack(entry.state) && Date.parse(entry.wakeAt) <= now,
    );
    const stale = entries.filter(
      (entry) =>
        saysItIsBack(entry.state) && now - Date.parse(entry.wakeAt) > RETURNED_LABEL_MILLIS,
    );
    if (due.length === 0 && stale.length === 0) return;
    const resolved = yield* resolveEntries(due, UNIFIED_INBOX);
    const happened = new Map<SnoozeEntry, ThreadEvent>();
    for (const entry of stale) happened.set(entry, { _tag: "expiredUnopened" });
    const at = isoAt(now);
    for (const { entry, rows, fromInbox } of resolved) {
      if (entry.reason._tag === "noReply") {
        const replied = fromInbox && rows.some((row) => hasNewMail(entry, row));
        let event: ThreadEvent = { _tag: "cameDue", at };
        if (replied) event = { _tag: "newMail" };
        else if (rows.length === 0) event = { _tag: "cameDueOutsideInbox" };
        happened.set(entry, event);
        continue;
      }
      happened.set(
        entry,
        !fromInbox || rows.length === 0 ? { _tag: "cameDueOutsideInbox" } : { _tag: "cameDue", at },
      );
    }
    const next = entries.flatMap((entry): ReadonlyArray<SnoozeEntry> => {
      const event = happened.get(entry);
      if (event === undefined) return [entry];
      const after = holdAfter(entry, event);
      return after === null ? [] : [after];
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
    const { startsAt } = yield* inboxStart.state;
    const nowIso = isoAt(yield* Clock.currentTimeMillis);
    const changed = new Map<SnoozeEntry, SnoozeEntry | null>();
    const shown = new Map<SnoozeEntry, SnoozeEntry | null>();
    for (const { entry, rows, fromInbox } of resolved) {
      if (entry.reason._tag === "noReply" && !fromInbox) continue;
      const afterItsMail = afterMail(entry, fromInbox ? rows : [], startsAt, nowIso);
      if (afterItsMail !== entry) {
        changed.set(entry, afterItsMail);
        shown.set(entry, afterItsMail);
        continue;
      }
      if (!fromInbox || rows.length === 0) continue;
      const inInbox = holdAfterAbsenceCheck(entry, true, nowIso);
      if (inInbox !== entry) changed.set(entry, inInbox);
    }
    if (changed.size === 0) return;
    const next = entries.flatMap((entry) => {
      if (!changed.has(entry)) return [entry];
      const after = changed.get(entry) ?? null;
      return after === null ? [] : [after];
    });
    if (shown.size === 0) {
      yield* replaceBook(next);
      return;
    }
    yield* commit(
      next,
      [
        ...[...shown].filter(([, after]) => after === null),
        ...[...shown].filter(([, after]) => after !== null),
      ].flatMap(([entry]) => entry.keys),
    );
  }).pipe(changes.withPermits(1));

  const lastAbsenceCheck = yield* Ref.make(Number.NEGATIVE_INFINITY);
  const checkAbsence = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now - (yield* Ref.get(lastAbsenceCheck)) < ABSENCE_CHECK_MILLIS) return;
    const entries = yield* Ref.get(book);
    const resolved = yield* resolveEntries(
      entries.filter((entry) => isBack(entry.state)),
      UNIFIED_INBOX,
    );
    const nowIso = isoAt(now);
    const changed = new Map<SnoozeEntry, SnoozeEntry | null>();
    for (const { entry, rows } of resolved) {
      const next = holdAfterAbsenceCheck(entry, rows.length > 0, nowIso);
      if (next !== entry) changed.set(entry, next);
    }
    if (changed.size > 0) {
      yield* replaceBook(
        entries.flatMap((entry) => {
          if (!changed.has(entry)) return [entry];
          const next = changed.get(entry) ?? null;
          return next === null ? [] : [next];
        }),
      );
    }
    yield* Ref.set(lastAbsenceCheck, now);
  }).pipe(changes.withPermits(1));

  const quietly = <E, R>(effect: Effect.Effect<void, E, R>) =>
    effect.pipe(Effect.catch(() => Effect.logWarning("A snooze check could not read the store.")));

  const untilNextWake = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const soonest = (yield* Ref.get(book))
      .filter((entry) => isHeldBack(entry.state))
      .reduce((earliest, entry) => Math.min(earliest, Date.parse(entry.wakeAt)), Infinity);
    return Math.max(0, Math.min(soonest - now, LONGEST_SLEEP_MILLIS));
  });

  const failedWakes = yield* Ref.make(0);
  const wakeAndWait = Effect.gen(function* () {
    const woke = yield* wakeDue.pipe(
      Effect.as(true),
      Effect.catch(() =>
        Effect.logWarning("A snooze wake check failed; it will be tried again.").pipe(
          Effect.as(false),
        ),
      ),
    );
    yield* quietly(checkAbsence);
    const failures = woke ? 0 : (yield* Ref.get(failedWakes)) + 1;
    yield* Ref.set(failedWakes, failures);
    const delay = failures === 0 ? yield* untilNextWake : retryDelay(failures);
    yield* Queue.take(rescheduled).pipe(
      Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void }),
    );
  });

  yield* Effect.gen(function* () {
    yield* quietly(reconcile);
    return yield* Effect.forever(wakeAndWait);
  }).pipe(Effect.forkScoped);

  yield* watcher.changes.pipe(
    Stream.filter(needsReconcile),
    Stream.runForEach(() => quietly(reconcile)),
    Effect.forkScoped,
  );

  return Snoozes.of({
    entries: Ref.get(book),
    apply: Effect.fn("Snoozes.apply")(function* (input) {
      const recorded =
        input.command._tag === "snooze"
          ? yield* inboxKeysOf(input.targets, input.command.reason._tag === "noReply")
          : [];
      const now = yield* Clock.currentTimeMillis;
      const entries = yield* Ref.get(book);
      const next = applyCommand(entries, input, now, recorded);
      yield* commit(
        next,
        input.targets.flatMap((target) => target.keys),
      );
      return input.targets.map((target) => ({
        replaced: entryFor(entries, target),
        left: entryFor(next, target),
      }));
    }, changes.withPermits(1)),
    restore: Effect.fn("Snoozes.restore")(function* ({ target, left, replaced }) {
      const entries = yield* Ref.get(book);
      const current = entryFor(entries, target);
      if (!isSameEntry(current, left)) return false;
      const keys = new Set(target.keys);
      const kept = entries.filter((entry) => !overlaps(entry, keys));
      yield* commit(replaced === null ? kept : [...kept, replaced], [
        ...target.keys,
        ...(current?.keys ?? []),
      ]);
      return true;
    }, changes.withPermits(1)),
  });
});

/** Snoozes kept in Maildust's application support folder; the made-up mailbox keeps its own file. */
export const layer = Layer.effect(Snoozes, make).pipe(Layer.provide(NodeServices.layer));
