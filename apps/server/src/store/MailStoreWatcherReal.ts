import { MailboxId, MessageId, type MailChange, type MessageKey } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";
import { readCatalog } from "./mailboxCatalog.ts";
import { idsParameter, messageKeyFor, numberColumn, textColumn } from "./messageRows.ts";
import * as SearchIndexer from "./SearchIndexer.ts";

const COALESCE_MILLIS = 15;
const BURST_COOLDOWN_MILLIS = 200;
const ACTIVE_SAFETY_CHECK_INTERVAL = Duration.seconds(3);
const IDLE_SAFETY_CHECK_INTERVAL = Duration.seconds(30);
const REWATCH_DELAY = Duration.seconds(2);
/** A change this large is cheaper for clients to treat as a full refresh. */
const MAX_REPORTED_MESSAGES = 2_000;
/** Mail can index a message before it writes the file; how long to wait for the body. */
const AWAIT_BODY_MILLIS = 15 * 60 * 1000;

const READ_BIT = 1;
const FLAGGED_BIT = 2;
const DELETED_BIT = 4;
const STATE_BITS = 8;

/**
 * Cheap to read, and different whenever something a client shows changes: new rows raise the
 * highest row id, Mail's own per-mailbox counters move on read, delete and label changes, and the
 * flagged index covers flags.
 */
const FINGERPRINT_SQL = `SELECT
  (SELECT max(ROWID) FROM messages) AS maxRowId,
  (SELECT count(*) FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1) AS flaggedCount,
  (SELECT total(ROWID) FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1) AS flaggedSum,
  (SELECT group_concat(ROWID || ':' || total_count || ':' || unread_count || ':' || deleted_count) FROM mailboxes) AS mailboxes`;

const MESSAGE_STATE_SQL = `SELECT ROWID, mailbox * ${STATE_BITS} + read * ${READ_BIT} + flagged * ${FLAGGED_BIT} + (deleted != 0) * ${DELETED_BIT}, global_message_id FROM messages`;
const LABELS_SQL = "SELECT message_id, group_concat(mailbox_id) FROM labels GROUP BY message_id";

const ABSENT = -1;

interface Snapshot {
  readonly fingerprint: string;
  readonly mailboxCounters: ReadonlyMap<string, string>;
  /** Indexed by row id: `mailbox × 8 + read, flagged and deleted bits`, or -1 for no row. */
  readonly states: Int32Array;
  readonly globalIds: Int32Array;
  readonly labels: ReadonlyMap<number, string>;
}

interface Diff {
  readonly accountsChanged: boolean;
  readonly mailboxIds: ReadonlyArray<number>;
  readonly messageIds: ReadonlyArray<number>;
  readonly removedMessageIds: ReadonlyArray<number>;
  readonly keys: ReadonlyArray<MessageKey>;
}

type Check =
  | { readonly _tag: "unchanged" }
  | { readonly _tag: "baseline" }
  | { readonly _tag: "changed"; readonly diff: Diff };

function directoryOf(path: string) {
  return path.slice(0, path.lastIndexOf("/"));
}

function fileNameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

function settleDelayMillis(sinceLastCheckMillis: number) {
  if (sinceLastCheckMillis >= BURST_COOLDOWN_MILLIS) return COALESCE_MILLIS;
  return Math.max(COALESCE_MILLIS, BURST_COOLDOWN_MILLIS - sinceLastCheckMillis);
}

function readFingerprint(store: OpenMailStore): string {
  const row = store.statement(FINGERPRINT_SQL).get();
  if (row === undefined) return "";
  return [
    numberColumn(row, "maxRowId"),
    numberColumn(row, "flaggedCount"),
    numberColumn(row, "flaggedSum"),
    textColumn(row, "mailboxes") ?? "",
  ].join("|");
}

function mailboxCountersOf(fingerprint: string): ReadonlyMap<string, string> {
  const counters = new Map<string, string>();
  const list = fingerprint.split("|")[3] ?? "";
  for (const entry of list.split(",")) {
    const separator = entry.indexOf(":");
    if (separator > 0) counters.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return counters;
}

function stateAt(states: Int32Array, rowId: number): number {
  if (rowId >= states.length) return ABSENT;
  return states[rowId] ?? ABSENT;
}

function isPresent(state: number): boolean {
  return state !== ABSENT && (state & DELETED_BIT) === 0;
}

function maxRowIdOf(fingerprint: string): number {
  return Number(fingerprint.split("|")[0]) || 0;
}

/** Labels change only with new rows or with a Gmail label's counters, so most checks reuse them. */
function labelsNeedRescan(
  store: OpenMailStore,
  previous: Snapshot | null,
  fingerprint: string,
  counters: ReadonlyMap<string, string>,
): boolean {
  if (previous === null || maxRowIdOf(previous.fingerprint) !== maxRowIdOf(fingerprint))
    return true;
  const catalog = readCatalog(store);
  for (const [mailboxId, value] of counters) {
    if (previous.mailboxCounters.get(mailboxId) === value) continue;
    if (catalog.byRowId.get(Number(mailboxId))?.sourceRowId !== null) return true;
  }
  return false;
}

function readLabels(store: OpenMailStore): ReadonlyMap<number, string> {
  const labels = new Map<number, string>();
  const statement = store.statement(LABELS_SQL);
  statement.setReturnArrays(true);
  for (const row of statement.all() as unknown as ReadonlyArray<readonly [number, string]>) {
    labels.set(row[0], row[1]);
  }
  return labels;
}

/** Reads the fingerprint and, when it moved, every message's state. Run it in one read transaction. */
function readSnapshot(store: OpenMailStore, previous: Snapshot | null): Snapshot | null {
  const fingerprint = readFingerprint(store);
  if (previous !== null && previous.fingerprint === fingerprint) return null;
  const maxRowId = maxRowIdOf(fingerprint);
  const counters = mailboxCountersOf(fingerprint);
  const states = new Int32Array(maxRowId + 1).fill(ABSENT);
  const globalIds = new Int32Array(maxRowId + 1);
  const statement = store.statement(MESSAGE_STATE_SQL);
  statement.setReturnArrays(true);
  for (const row of statement.all() as unknown as ReadonlyArray<
    readonly [number, number, number]
  >) {
    if (row[0] > maxRowId) continue;
    states[row[0]] = row[1];
    globalIds[row[0]] = row[2];
  }
  const labels =
    previous !== null && !labelsNeedRescan(store, previous, fingerprint, counters)
      ? previous.labels
      : readLabels(store);
  return { fingerprint, mailboxCounters: counters, states, globalIds, labels };
}

function labelIds(labels: string | undefined): ReadonlyArray<number> {
  if (labels === undefined || labels === "") return [];
  return labels.split(",").map(Number);
}

function diffSnapshots(store: OpenMailStore, previous: Snapshot, next: Snapshot): Diff {
  const mailboxIds = new Set<number>();
  const messageIds: Array<number> = [];
  const removedMessageIds: Array<number> = [];
  const globalIdsForKeys = new Set<number>();
  const labelsMayDiffer = previous.labels !== next.labels;

  const touch = (state: number, labels: string | undefined, globalId: number | undefined) => {
    mailboxIds.add(Math.floor(state / STATE_BITS));
    for (const labelId of labelIds(labels)) mailboxIds.add(labelId);
    if (globalId !== undefined) globalIdsForKeys.add(globalId);
  };

  const length = Math.max(previous.states.length, next.states.length);
  for (let rowId = 0; rowId < length; rowId += 1) {
    const before = stateAt(previous.states, rowId);
    const after = stateAt(next.states, rowId);
    const labelsBefore = labelsMayDiffer ? previous.labels.get(rowId) : undefined;
    const labelsAfter = labelsMayDiffer ? next.labels.get(rowId) : undefined;
    if (before === after && labelsBefore === labelsAfter) continue;
    const wasPresent = isPresent(before);
    const nowPresent = isPresent(after);
    if (!wasPresent && !nowPresent) continue;
    if (nowPresent) {
      messageIds.push(rowId);
      touch(after, next.labels.get(rowId), next.globalIds[rowId]);
    } else {
      removedMessageIds.push(rowId);
    }
    if (wasPresent) touch(before, previous.labels.get(rowId), previous.globalIds[rowId]);
  }
  for (const [mailboxId, counters] of next.mailboxCounters) {
    if (previous.mailboxCounters.get(mailboxId) !== counters) mailboxIds.add(Number(mailboxId));
  }
  const accountsChanged =
    previous.mailboxCounters.size !== next.mailboxCounters.size ||
    [...next.mailboxCounters.keys()].some((mailboxId) => !previous.mailboxCounters.has(mailboxId));

  const touched = messageIds.length + removedMessageIds.length;
  return {
    accountsChanged,
    mailboxIds: [...mailboxIds],
    messageIds,
    removedMessageIds,
    keys: touched <= MAX_REPORTED_MESSAGES ? keysFor(store, [...globalIdsForKeys]) : [],
  };
}

function keysFor(
  store: OpenMailStore,
  globalIds: ReadonlyArray<number>,
): ReadonlyArray<MessageKey> {
  if (globalIds.length === 0) return [];
  const headers = store
    .statement(
      "SELECT ROWID AS globalId, message_id_header AS header FROM message_global_data WHERE ROWID IN (SELECT value FROM json_each(?))",
    )
    .all(idsParameter(globalIds));
  const keys = headers.map((row) =>
    messageKeyFor(textColumn(row, "header"), numberColumn(row, "globalId")),
  );
  return [...new Set(keys)];
}

/** Messages whose file Mail wrote after their row appeared, described from the latest snapshot. */
function describeArrivedBodies(
  store: OpenMailStore,
  snapshot: Snapshot,
  rowIds: ReadonlyArray<number>,
): Diff {
  const present = rowIds.filter((rowId) => isPresent(stateAt(snapshot.states, rowId)));
  const mailboxIds = new Set<number>();
  const globalIds: Array<number> = [];
  for (const rowId of present) {
    mailboxIds.add(Math.floor(stateAt(snapshot.states, rowId) / STATE_BITS));
    for (const labelId of labelIds(snapshot.labels.get(rowId))) mailboxIds.add(labelId);
    const globalId = snapshot.globalIds[rowId];
    if (globalId !== undefined) globalIds.push(globalId);
  }
  return {
    accountsChanged: false,
    mailboxIds: [...mailboxIds],
    messageIds: present,
    removedMessageIds: [],
    keys: keysFor(store, globalIds),
  };
}

const make = Effect.gen(function* () {
  const database = yield* MailStoreDatabase.MailStoreDatabase;
  const indexer = yield* SearchIndexer.SearchIndexer;
  const fileSystem = yield* FileSystem.FileSystem;
  const published = yield* PubSub.unbounded<MailChange>();
  const sequence = yield* Ref.make(0);
  let current: Snapshot | null = null;
  const awaitingBody = new Map<number, number>();
  const triggers = yield* Queue.sliding<void>(1);
  const bodyWaitStarted = yield* Queue.sliding<void>(1);
  let lastCheckFinishedAt = 0;

  const check = database.readTransaction(
    database.use((store): Check => {
      const previous = current;
      const next = readSnapshot(store, previous);
      if (next === null) return { _tag: "unchanged" };
      current = next;
      if (previous === null) return { _tag: "baseline" };
      return { _tag: "changed", diff: diffSnapshots(store, previous, next) };
    }),
  );

  const publish = (change: (sequence: number) => MailChange) =>
    Ref.updateAndGet(sequence, (value) => value + 1).pipe(
      Effect.flatMap((next) => PubSub.publish(published, change(next))),
    );

  const report = Effect.fn("MailStoreWatcher.report")(function* (diff: Diff) {
    const touched = diff.messageIds.length + diff.removedMessageIds.length;
    if (touched > MAX_REPORTED_MESSAGES) {
      yield* publish((next) => ({ _tag: "resync", sequence: next }));
      yield* indexer.requestSweep;
      return;
    }
    if (touched === 0 && diff.mailboxIds.length === 0 && !diff.accountsChanged) return;
    const withoutFile = yield* indexer.indexNow(diff.messageIds);
    const now = yield* Clock.currentTimeMillis;
    for (const rowId of withoutFile) awaitingBody.set(rowId, now);
    if (withoutFile.length > 0) yield* Queue.offer(bodyWaitStarted, undefined);
    yield* publishChanged(diff);
  });

  const publishChanged = (diff: Diff) =>
    publish((next) => ({
      _tag: "changed",
      sequence: next,
      accountsChanged: diff.accountsChanged,
      mailboxIds: diff.mailboxIds.map((mailboxId) => MailboxId.make(String(mailboxId))),
      messageIds: diff.messageIds.map((rowId) => MessageId.make(String(rowId))),
      removedMessageIds: diff.removedMessageIds.map((rowId) => MessageId.make(String(rowId))),
      messageKeys: diff.keys,
    }));

  const reportArrivedBodies = Effect.gen(function* () {
    if (awaitingBody.size === 0) return;
    const now = yield* Clock.currentTimeMillis;
    for (const [rowId, since] of awaitingBody) {
      if (now - since > AWAIT_BODY_MILLIS) awaitingBody.delete(rowId);
    }
    const waiting = [...awaitingBody.keys()];
    const stillWithoutFile = new Set(yield* indexer.indexNow(waiting));
    const arrived = waiting.filter((rowId) => !stillWithoutFile.has(rowId));
    for (const rowId of arrived) awaitingBody.delete(rowId);
    const snapshot = current;
    if (arrived.length === 0 || snapshot === null) return;
    const diff = yield* database.use((store) => describeArrivedBodies(store, snapshot, arrived));
    if (diff.messageIds.length > 0) yield* publishChanged(diff);
  }).pipe(Effect.catchTags({ MailStoreUnavailableError: () => Effect.void }));

  const initial = yield* check.pipe(Effect.orElseSucceed((): Check => ({ _tag: "unchanged" })));
  const hadBaseline = initial._tag === "baseline";

  const runCheck = check.pipe(
    Effect.flatMap((result) => {
      switch (result._tag) {
        case "unchanged":
          return Effect.void;
        case "baseline":
          return hadBaseline
            ? Effect.void
            : publish((next) => ({ _tag: "resync", sequence: next })).pipe(
                Effect.andThen(indexer.requestSweep),
              );
        case "changed":
          return report(result.diff);
      }
    }),
    Effect.catchTags({ MailStoreUnavailableError: () => Effect.void }),
  );

  const checkOnTrigger = Effect.gen(function* () {
    yield* Queue.take(triggers);
    const sinceLastCheck = (yield* Clock.currentTimeMillis) - lastCheckFinishedAt;
    yield* Effect.sleep(Duration.millis(settleDelayMillis(sinceLastCheck)));
    yield* Queue.clear(triggers);
    yield* runCheck;
    yield* reportArrivedBodies;
    lastCheckFinishedAt = yield* Clock.currentTimeMillis;
  });
  yield* checkOnTrigger.pipe(Effect.forever, Effect.forkScoped);

  const safetyCheckStep = Effect.gen(function* () {
    yield* Queue.clear(bodyWaitStarted);
    const needsActiveChecks = current === null || awaitingBody.size > 0;
    if (needsActiveChecks) {
      yield* Effect.sleep(ACTIVE_SAFETY_CHECK_INTERVAL);
      yield* Queue.offer(triggers, undefined);
      return;
    }
    const wokeForBody = yield* Queue.take(bodyWaitStarted).pipe(
      Effect.as(true),
      Effect.timeoutOrElse({
        duration: IDLE_SAFETY_CHECK_INTERVAL,
        orElse: () => Effect.succeed(false),
      }),
    );
    if (!wokeForBody) yield* Queue.offer(triggers, undefined);
  });
  yield* safetyCheckStep.pipe(Effect.forever, Effect.forkScoped);

  const watchWriteAheadLog = database
    .use((store) => store.location.walPath)
    .pipe(
      Effect.flatMap((walPath) =>
        fileSystem.watch(walPath).pipe(
          Stream.takeUntil((event) => event._tag === "Remove"),
          Stream.runForEach(() => Queue.offer(triggers, undefined)),
        ),
      ),
      Effect.ignore,
      Effect.andThen(Effect.sleep(REWATCH_DELAY)),
      Effect.forever,
    );
  yield* Effect.forkScoped(watchWriteAheadLog);

  const watchMailDataDirectory = database
    .use((store) => store.location)
    .pipe(
      Effect.flatMap((location) => {
        const watchedNames = new Set([
          fileNameOf(location.indexPath),
          fileNameOf(location.walPath),
        ]);
        return fileSystem.watch(directoryOf(location.indexPath)).pipe(
          Stream.filter((event) => watchedNames.has(fileNameOf(event.path))),
          Stream.runForEach(() => Queue.offer(triggers, undefined)),
        );
      }),
      Effect.ignore,
      Effect.andThen(Effect.sleep(REWATCH_DELAY)),
      Effect.forever,
    );
  yield* Effect.forkScoped(watchMailDataDirectory);

  return MailStoreWatcher.MailStoreWatcher.of({
    changes: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(published);
        const synced: MailChange = { _tag: "synced", sequence: yield* Ref.get(sequence) };
        return Stream.concat(Stream.make(synced), Stream.fromSubscription(subscription));
      }),
    ),
    announce: Effect.fn("MailStoreWatcherReal.announce")(function* (messageKeys) {
      yield* publish((next) => ({
        _tag: "changed",
        sequence: next,
        accountsChanged: false,
        mailboxIds: [],
        messageIds: [],
        removedMessageIds: [],
        messageKeys,
      }));
    }),
  });
});

export const layer = Layer.effect(MailStoreWatcher.MailStoreWatcher, make);
