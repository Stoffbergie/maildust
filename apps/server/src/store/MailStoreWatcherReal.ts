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
/** Full snapshot audit cadence to self-heal against any compensating counter changes. */
const FULL_AUDIT_EVERY_CHECKS = 60;
const ARRAY_GROWTH_HEADROOM = 1_024;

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

const STATE_EXPRESSION = `mailbox * ${STATE_BITS} + read * ${READ_BIT} + flagged * ${FLAGGED_BIT} + (deleted != 0) * ${DELETED_BIT}`;
const MESSAGE_STATE_SQL = `SELECT ROWID, ${STATE_EXPRESSION}, global_message_id FROM messages`;
const NEW_MESSAGES_SQL = `SELECT ROWID, ${STATE_EXPRESSION}, global_message_id FROM messages WHERE ROWID > ?`;
const MESSAGES_BY_IDS_SQL = `SELECT ROWID, ${STATE_EXPRESSION}, global_message_id FROM messages WHERE ROWID IN (SELECT value FROM json_each(?))`;
const FLAGGED_MESSAGES_SQL = `SELECT ROWID, ${STATE_EXPRESSION}, global_message_id FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1`;
const UNREAD_BY_MAILBOXES_SQL = `SELECT ROWID, ${STATE_EXPRESSION}, global_message_id FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index WHERE read = 0 AND deleted = 0 AND mailbox IN (SELECT value FROM json_each(?))`;
const LABELS_SQL = "SELECT message_id, group_concat(mailbox_id) FROM labels GROUP BY message_id";
const NEW_LABELS_SQL =
  "SELECT message_id, group_concat(mailbox_id) FROM labels WHERE message_id > ? GROUP BY message_id";
const LABELS_BY_IDS_SQL =
  "SELECT message_id, group_concat(mailbox_id) FROM labels WHERE message_id IN (SELECT value FROM json_each(?)) GROUP BY message_id";

const ABSENT = -1;

interface MailboxCounter {
  readonly total: number;
  readonly unread: number;
  readonly deleted: number;
}

interface ParsedFingerprint {
  readonly raw: string;
  readonly maxRowId: number;
  readonly flaggedCount: number;
  readonly flaggedSum: number;
  readonly mailboxCounters: ReadonlyMap<number, MailboxCounter>;
}

interface RowUpdate {
  readonly state: number;
  readonly globalId: number;
  readonly labels: string | undefined;
}

interface Snapshot {
  fingerprint: string;
  maxRowId: number;
  flaggedCount: number;
  flaggedSum: number;
  mailboxCounters: ReadonlyMap<number, MailboxCounter>;
  readonly labelMailboxIds: ReadonlySet<number>;
  /** Indexed by row id: `mailbox × 8 + read, flagged and deleted bits`, or -1 for no row. */
  states: Int32Array;
  globalIds: Int32Array;
  labels: Map<number, string>;
  flaggedRowIds: Set<number>;
  unreadByMailbox: Map<number, Set<number>>;
  incrementalChecks: number;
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

function parseMailboxCounters(list: string): ReadonlyMap<number, MailboxCounter> {
  const counters = new Map<number, MailboxCounter>();
  if (list === "") return counters;
  for (const entry of list.split(",")) {
    const parts = entry.split(":");
    if (parts.length !== 4) continue;
    const mailboxId = Number(parts[0]);
    if (!Number.isFinite(mailboxId)) continue;
    counters.set(mailboxId, {
      total: Number(parts[1]) || 0,
      unread: Number(parts[2]) || 0,
      deleted: Number(parts[3]) || 0,
    });
  }
  return counters;
}

function readFingerprint(store: OpenMailStore): ParsedFingerprint {
  const row = store.statement(FINGERPRINT_SQL).get();
  if (row === undefined) {
    return {
      raw: "",
      maxRowId: 0,
      flaggedCount: 0,
      flaggedSum: 0,
      mailboxCounters: new Map(),
    };
  }
  const maxRowId = numberColumn(row, "maxRowId");
  const flaggedCount = numberColumn(row, "flaggedCount");
  const flaggedSum = numberColumn(row, "flaggedSum");
  const mailboxes = textColumn(row, "mailboxes") ?? "";
  return {
    raw: [maxRowId, flaggedCount, flaggedSum, mailboxes].join("|"),
    maxRowId,
    flaggedCount,
    flaggedSum,
    mailboxCounters: parseMailboxCounters(mailboxes),
  };
}

function sameCounter(left: MailboxCounter | undefined, right: MailboxCounter | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.total === right.total && left.unread === right.unread && left.deleted === right.deleted
  );
}

function stateAt(states: Int32Array, rowId: number): number {
  if (rowId >= states.length) return ABSENT;
  return states[rowId] ?? ABSENT;
}

function isPresent(state: number): boolean {
  return state !== ABSENT && (state & DELETED_BIT) === 0;
}

function isFlaggedState(state: number): boolean {
  return state !== ABSENT && (state & FLAGGED_BIT) !== 0;
}

function isUnreadPresent(state: number): boolean {
  return isPresent(state) && (state & READ_BIT) === 0;
}

function mailboxOf(state: number): number {
  return Math.floor(state / STATE_BITS);
}

function addUnread(unreadByMailbox: Map<number, Set<number>>, mailboxId: number, rowId: number) {
  let set = unreadByMailbox.get(mailboxId);
  if (set === undefined) {
    set = new Set();
    unreadByMailbox.set(mailboxId, set);
  }
  set.add(rowId);
}

function removeUnread(unreadByMailbox: Map<number, Set<number>>, mailboxId: number, rowId: number) {
  const set = unreadByMailbox.get(mailboxId);
  if (set === undefined) return;
  set.delete(rowId);
  if (set.size === 0) unreadByMailbox.delete(mailboxId);
}

/** Labels change only with new rows or with a Gmail label's counters, so most checks reuse them. */
function labelsNeedRescan(
  previous: Snapshot | null,
  fingerprint: ParsedFingerprint,
  labelMailboxIds: ReadonlySet<number>,
): boolean {
  if (previous === null || previous.maxRowId !== fingerprint.maxRowId) return true;
  for (const [mailboxId, counter] of fingerprint.mailboxCounters) {
    if (sameCounter(previous.mailboxCounters.get(mailboxId), counter)) continue;
    if (labelMailboxIds.has(mailboxId)) return true;
  }
  return false;
}

function internLabel(pool: Map<string, string>, value: string): string {
  const existing = pool.get(value);
  if (existing !== undefined) return existing;
  pool.set(value, value);
  return value;
}

function readLabels(store: OpenMailStore, pool: Map<string, string>): Map<number, string> {
  const labels = new Map<number, string>();
  const statement = store.statement(LABELS_SQL);
  statement.setReturnArrays(true);
  for (const row of statement.all() as unknown as ReadonlyArray<readonly [number, string]>) {
    labels.set(row[0], internLabel(pool, row[1]));
  }
  return labels;
}

/** Reads every message's state for an already-fetched fingerprint. Run inside one read transaction. */
function readFullSnapshot(
  store: OpenMailStore,
  previous: Snapshot | null,
  fingerprint: ParsedFingerprint,
  labelPool: Map<string, string>,
): Snapshot {
  const capacity = fingerprint.maxRowId + 1 + ARRAY_GROWTH_HEADROOM;
  const states = new Int32Array(capacity).fill(ABSENT);
  const globalIds = new Int32Array(capacity);
  const flaggedRowIds = new Set<number>();
  const unreadByMailbox = new Map<number, Set<number>>();
  const statement = store.statement(MESSAGE_STATE_SQL);
  statement.setReturnArrays(true);
  for (const row of statement.all() as unknown as ReadonlyArray<
    readonly [number, number, number]
  >) {
    const rowId = row[0];
    if (rowId > fingerprint.maxRowId) continue;
    const state = row[1];
    states[rowId] = state;
    globalIds[rowId] = row[2];
    if (isFlaggedState(state)) flaggedRowIds.add(rowId);
    if (isUnreadPresent(state)) addUnread(unreadByMailbox, mailboxOf(state), rowId);
  }
  const labelMailboxIds = new Set<number>();
  for (const [rowId, mailbox] of readCatalog(store).byRowId) {
    if (mailbox.sourceRowId !== null) labelMailboxIds.add(rowId);
  }
  const labels =
    previous !== null && !labelsNeedRescan(previous, fingerprint, labelMailboxIds)
      ? previous.labels
      : readLabels(store, labelPool);
  return {
    fingerprint: fingerprint.raw,
    maxRowId: fingerprint.maxRowId,
    flaggedCount: fingerprint.flaggedCount,
    flaggedSum: fingerprint.flaggedSum,
    mailboxCounters: fingerprint.mailboxCounters,
    labelMailboxIds,
    states,
    globalIds,
    labels,
    flaggedRowIds,
    unreadByMailbox,
    incrementalChecks: 0,
  };
}

function queryRows(
  store: OpenMailStore,
  sql: string,
  ...params: Array<string | number>
): ReadonlyArray<readonly [number, number, number]> {
  const statement = store.statement(sql);
  statement.setReturnArrays(true);
  return statement.all(...params) as unknown as ReadonlyArray<readonly [number, number, number]>;
}

function queryLabelMap(
  store: OpenMailStore,
  sql: string,
  param: string | number,
  labelPool: Map<string, string>,
): Map<number, string> {
  const result = new Map<number, string>();
  const statement = store.statement(sql);
  statement.setReturnArrays(true);
  for (const row of statement.all(param) as unknown as ReadonlyArray<readonly [number, string]>) {
    result.set(row[0], internLabel(labelPool, row[1]));
  }
  return result;
}

function findPresentSiblings(snapshot: Snapshot, newGlobals: ReadonlySet<number>): Array<number> {
  if (newGlobals.size === 0) return [];
  const siblings: Array<number> = [];
  const limit = Math.min(snapshot.maxRowId, snapshot.states.length - 1);
  if (newGlobals.size === 1) {
    const target = newGlobals.values().next().value;
    if (target === undefined) return [];
    for (let rowId = 0; rowId <= limit; rowId += 1) {
      if (snapshot.globalIds[rowId] === target && isPresent(snapshot.states[rowId] ?? ABSENT)) {
        siblings.push(rowId);
      }
    }
    return siblings;
  }
  for (let rowId = 0; rowId <= limit; rowId += 1) {
    const globalId = snapshot.globalIds[rowId] ?? 0;
    if (globalId !== 0 && newGlobals.has(globalId) && isPresent(snapshot.states[rowId] ?? ABSENT)) {
      siblings.push(rowId);
    }
  }
  return siblings;
}

interface MailboxDelta {
  present: number;
  deleted: number;
  unread: number;
}

function addMailboxDelta(
  deltas: Map<number, MailboxDelta>,
  mailboxId: number,
  present: number,
  deleted: number,
  unread: number,
) {
  let delta = deltas.get(mailboxId);
  if (delta === undefined) {
    delta = { present: 0, deleted: 0, unread: 0 };
    deltas.set(mailboxId, delta);
  }
  delta.present += present;
  delta.deleted += deleted;
  delta.unread += unread;
}

function applyRowContribution(
  deltas: Map<number, MailboxDelta>,
  state: number,
  labels: string | undefined,
  sign: 1 | -1,
) {
  if (state === ABSENT) return;
  const deleted = (state & DELETED_BIT) !== 0;
  const present = deleted ? 0 : sign;
  const deletedDelta = deleted ? sign : 0;
  const unread = !deleted && (state & READ_BIT) === 0 ? sign : 0;
  addMailboxDelta(deltas, mailboxOf(state), present, deletedDelta, unread);
  for (const labelId of labelIds(labels)) {
    addMailboxDelta(deltas, labelId, present, deletedDelta, unread);
  }
}

function verifyIncrementalConservation(
  previous: Snapshot,
  next: ParsedFingerprint,
  updates: ReadonlyMap<number, RowUpdate>,
): boolean {
  let flaggedCountDelta = 0;
  let flaggedSumDelta = 0;
  const mailboxDeltas = new Map<number, MailboxDelta>();
  for (const [rowId, update] of updates) {
    const beforeState = stateAt(previous.states, rowId);
    const beforeLabels = previous.labels.get(rowId);
    if (beforeState === update.state && beforeLabels === update.labels) continue;
    if (isFlaggedState(beforeState)) {
      flaggedCountDelta -= 1;
      flaggedSumDelta -= rowId;
    }
    if (isFlaggedState(update.state)) {
      flaggedCountDelta += 1;
      flaggedSumDelta += rowId;
    }
    applyRowContribution(mailboxDeltas, beforeState, beforeLabels, -1);
    applyRowContribution(mailboxDeltas, update.state, update.labels, 1);
  }
  if (
    previous.flaggedCount + flaggedCountDelta !== next.flaggedCount ||
    previous.flaggedSum + flaggedSumDelta !== next.flaggedSum
  ) {
    return false;
  }
  for (const [mailboxId, nextCounter] of next.mailboxCounters) {
    const prevCounter = previous.mailboxCounters.get(mailboxId);
    if (prevCounter === undefined) return false;
    const actualTotal = nextCounter.total - prevCounter.total;
    const actualUnread = nextCounter.unread - prevCounter.unread;
    const actualDeleted = nextCounter.deleted - prevCounter.deleted;
    const explained = mailboxDeltas.get(mailboxId);
    const expPresent = explained?.present ?? 0;
    const expDeleted = explained?.deleted ?? 0;
    const expUnread = explained?.unread ?? 0;
    if (actualUnread !== expUnread || actualDeleted !== expDeleted) return false;
    if (actualTotal !== expPresent && actualTotal !== expPresent + expDeleted) return false;
  }
  return true;
}

function ensureCapacity(snapshot: Snapshot, maxRowId: number) {
  if (maxRowId < snapshot.states.length) return;
  const nextLength = Math.max(maxRowId + 1 + ARRAY_GROWTH_HEADROOM, snapshot.states.length * 2);
  const nextStates = new Int32Array(nextLength).fill(ABSENT);
  nextStates.set(snapshot.states);
  const nextGlobalIds = new Int32Array(nextLength);
  nextGlobalIds.set(snapshot.globalIds);
  snapshot.states = nextStates;
  snapshot.globalIds = nextGlobalIds;
}

function collectNewRowUpdates(
  store: OpenMailStore,
  snapshot: Snapshot,
  nextMaxRowId: number,
  labelPool: Map<string, string>,
  updates: Map<number, RowUpdate>,
) {
  if (nextMaxRowId <= snapshot.maxRowId) return;
  const newRows = queryRows(store, NEW_MESSAGES_SQL, snapshot.maxRowId);
  const newLabels = queryLabelMap(store, NEW_LABELS_SQL, snapshot.maxRowId, labelPool);
  const newGlobals = new Set<number>();
  for (const [rowId, state, globalId] of newRows) {
    if (rowId > nextMaxRowId) continue;
    updates.set(rowId, { state, globalId, labels: newLabels.get(rowId) });
    if (globalId !== 0) newGlobals.add(globalId);
  }
  const siblings = findPresentSiblings(snapshot, newGlobals);
  if (siblings.length === 0) return;
  const siblingParam = idsParameter(siblings);
  const siblingRows = new Map<number, readonly [number, number]>();
  for (const [rowId, state, globalId] of queryRows(store, MESSAGES_BY_IDS_SQL, siblingParam)) {
    siblingRows.set(rowId, [state, globalId]);
  }
  const siblingLabels = queryLabelMap(store, LABELS_BY_IDS_SQL, siblingParam, labelPool);
  for (const rowId of siblings) {
    const found = siblingRows.get(rowId);
    if (found === undefined) {
      updates.set(rowId, { state: ABSENT, globalId: 0, labels: undefined });
    } else {
      updates.set(rowId, {
        state: found[0],
        globalId: found[1],
        labels: siblingLabels.get(rowId),
      });
    }
  }
}

function collectFlaggedUpdates(
  store: OpenMailStore,
  snapshot: Snapshot,
  next: ParsedFingerprint,
  updates: Map<number, RowUpdate>,
  recheckRowIds: Set<number>,
) {
  if (next.flaggedCount === snapshot.flaggedCount && next.flaggedSum === snapshot.flaggedSum)
    return;
  const currentFlagged = new Set<number>();
  for (const [rowId, state, globalId] of queryRows(store, FLAGGED_MESSAGES_SQL)) {
    if (rowId > next.maxRowId) continue;
    currentFlagged.add(rowId);
    if (updates.has(rowId)) continue;
    if (!snapshot.flaggedRowIds.has(rowId) || stateAt(snapshot.states, rowId) !== state) {
      updates.set(rowId, { state, globalId, labels: snapshot.labels.get(rowId) });
    }
  }
  for (const rowId of snapshot.flaggedRowIds) {
    if (!currentFlagged.has(rowId) && !updates.has(rowId)) recheckRowIds.add(rowId);
  }
}

function collectUnreadUpdates(
  store: OpenMailStore,
  snapshot: Snapshot,
  next: ParsedFingerprint,
  updates: Map<number, RowUpdate>,
  recheckRowIds: Set<number>,
) {
  const explainedUnreadByStorage = new Map<number, number>();
  for (const [rowId, update] of updates) {
    const before = stateAt(snapshot.states, rowId);
    if (isUnreadPresent(before)) {
      const mailboxId = mailboxOf(before);
      explainedUnreadByStorage.set(mailboxId, (explainedUnreadByStorage.get(mailboxId) ?? 0) - 1);
    }
    if (isUnreadPresent(update.state)) {
      const mailboxId = mailboxOf(update.state);
      explainedUnreadByStorage.set(mailboxId, (explainedUnreadByStorage.get(mailboxId) ?? 0) + 1);
    }
  }

  const unreadMailboxesToCheck: Array<number> = [];
  for (const [mailboxId, nextCounter] of next.mailboxCounters) {
    if (snapshot.labelMailboxIds.has(mailboxId)) continue;
    const prevCounter = snapshot.mailboxCounters.get(mailboxId);
    if (prevCounter === undefined) continue;
    const remaining =
      nextCounter.unread - prevCounter.unread - (explainedUnreadByStorage.get(mailboxId) ?? 0);
    if (remaining !== 0) unreadMailboxesToCheck.push(mailboxId);
  }
  if (unreadMailboxesToCheck.length === 0) return;

  const currentUnread = new Map<number, Set<number>>();
  for (const mailboxId of unreadMailboxesToCheck) currentUnread.set(mailboxId, new Set());
  for (const [rowId, state, globalId] of queryRows(
    store,
    UNREAD_BY_MAILBOXES_SQL,
    idsParameter(unreadMailboxesToCheck),
  )) {
    if (rowId > next.maxRowId) continue;
    const mailboxId = mailboxOf(state);
    currentUnread.get(mailboxId)?.add(rowId);
    if (updates.has(rowId)) continue;
    if (
      !snapshot.unreadByMailbox.get(mailboxId)?.has(rowId) ||
      stateAt(snapshot.states, rowId) !== state
    ) {
      updates.set(rowId, { state, globalId, labels: snapshot.labels.get(rowId) });
    }
  }
  for (const mailboxId of unreadMailboxesToCheck) {
    const nowSet = currentUnread.get(mailboxId);
    const prevSet = snapshot.unreadByMailbox.get(mailboxId);
    if (prevSet === undefined || nowSet === undefined) continue;
    for (const rowId of prevSet) {
      if (!nowSet.has(rowId) && !updates.has(rowId)) recheckRowIds.add(rowId);
    }
  }
}

function recheckRows(
  store: OpenMailStore,
  snapshot: Snapshot,
  recheckRowIds: ReadonlySet<number>,
  updates: Map<number, RowUpdate>,
) {
  if (recheckRowIds.size === 0) return;
  const rechecked = new Map<number, readonly [number, number]>();
  for (const [rowId, state, globalId] of queryRows(
    store,
    MESSAGES_BY_IDS_SQL,
    idsParameter([...recheckRowIds]),
  )) {
    rechecked.set(rowId, [state, globalId]);
  }
  for (const rowId of recheckRowIds) {
    const found = rechecked.get(rowId);
    if (found === undefined) {
      updates.set(rowId, { state: ABSENT, globalId: 0, labels: undefined });
    } else {
      updates.set(rowId, {
        state: found[0],
        globalId: found[1],
        labels: snapshot.labels.get(rowId),
      });
    }
  }
}

/**
 * Attempts to resolve a fingerprint change with indexed queries instead of a full scan of
 * `messages` and `labels`. Returns `null` whenever any counter delta cannot be 100% explained.
 */
function tryIncrementalDiff(
  store: OpenMailStore,
  snapshot: Snapshot,
  next: ParsedFingerprint,
  labelPool: Map<string, string>,
): Diff | null {
  if (snapshot.incrementalChecks >= FULL_AUDIT_EVERY_CHECKS) return null;
  if (next.maxRowId < snapshot.maxRowId) return null;
  if (snapshot.mailboxCounters.size !== next.mailboxCounters.size) return null;
  for (const mailboxId of next.mailboxCounters.keys()) {
    if (!snapshot.mailboxCounters.has(mailboxId)) return null;
  }

  const updates = new Map<number, RowUpdate>();
  const recheckRowIds = new Set<number>();

  collectNewRowUpdates(store, snapshot, next.maxRowId, labelPool, updates);
  collectFlaggedUpdates(store, snapshot, next, updates, recheckRowIds);
  collectUnreadUpdates(store, snapshot, next, updates, recheckRowIds);
  recheckRows(store, snapshot, recheckRowIds, updates);

  if (!verifyIncrementalConservation(snapshot, next, updates)) return null;

  const builder = createDiffBuilder();
  const sortedRowIds = [...updates.keys()].toSorted((left, right) => left - right);
  for (const rowId of sortedRowIds) {
    const update = updates.get(rowId);
    if (update === undefined) continue;
    builder.recordRow(
      rowId,
      stateAt(snapshot.states, rowId),
      update.state,
      snapshot.labels.get(rowId),
      update.labels,
      snapshot.globalIds[rowId],
      update.globalId,
    );
  }
  const diff = builder.finish(store, snapshot.mailboxCounters, next.mailboxCounters, false);

  ensureCapacity(snapshot, next.maxRowId);
  for (const rowId of sortedRowIds) {
    const update = updates.get(rowId);
    if (update === undefined) continue;
    const before = stateAt(snapshot.states, rowId);
    if (isFlaggedState(before)) snapshot.flaggedRowIds.delete(rowId);
    if (isFlaggedState(update.state)) snapshot.flaggedRowIds.add(rowId);
    if (isUnreadPresent(before)) removeUnread(snapshot.unreadByMailbox, mailboxOf(before), rowId);
    if (isUnreadPresent(update.state)) {
      addUnread(snapshot.unreadByMailbox, mailboxOf(update.state), rowId);
    }
    snapshot.states[rowId] = update.state;
    snapshot.globalIds[rowId] = update.globalId;
    if (update.labels === undefined) snapshot.labels.delete(rowId);
    else snapshot.labels.set(rowId, update.labels);
  }

  snapshot.fingerprint = next.raw;
  snapshot.maxRowId = next.maxRowId;
  snapshot.flaggedCount = next.flaggedCount;
  snapshot.flaggedSum = next.flaggedSum;
  snapshot.mailboxCounters = next.mailboxCounters;
  snapshot.incrementalChecks += 1;

  return diff;
}

function labelIds(labels: string | undefined): ReadonlyArray<number> {
  if (labels === undefined || labels === "") return [];
  return labels.split(",").map(Number);
}

function createDiffBuilder() {
  const mailboxIds = new Set<number>();
  const messageIds: Array<number> = [];
  const removedMessageIds: Array<number> = [];
  const globalIdsForKeys = new Set<number>();
  const touch = (state: number, labels: string | undefined, globalId: number | undefined) => {
    mailboxIds.add(mailboxOf(state));
    for (const labelId of labelIds(labels)) mailboxIds.add(labelId);
    if (globalId !== undefined) globalIdsForKeys.add(globalId);
  };

  return {
    recordRow(
      rowId: number,
      before: number,
      after: number,
      beforeLabels: string | undefined,
      afterLabels: string | undefined,
      beforeGlobal: number | undefined,
      afterGlobal: number | undefined,
    ) {
      if (before === after && beforeLabels === afterLabels) return;
      const wasPresent = isPresent(before);
      const nowPresent = isPresent(after);
      if (!wasPresent && !nowPresent) return;
      if (nowPresent) {
        messageIds.push(rowId);
        touch(after, afterLabels, afterGlobal);
      } else {
        removedMessageIds.push(rowId);
      }
      if (wasPresent) touch(before, beforeLabels, beforeGlobal);
    },
    finish(
      store: OpenMailStore,
      previousCounters: ReadonlyMap<number, MailboxCounter>,
      nextCounters: ReadonlyMap<number, MailboxCounter>,
      accountsChanged: boolean,
    ): Diff {
      for (const [mailboxId, counter] of nextCounters) {
        if (!sameCounter(previousCounters.get(mailboxId), counter)) mailboxIds.add(mailboxId);
      }
      const touched = messageIds.length + removedMessageIds.length;
      return {
        accountsChanged,
        mailboxIds: [...mailboxIds],
        messageIds,
        removedMessageIds,
        keys: touched <= MAX_REPORTED_MESSAGES ? keysFor(store, [...globalIdsForKeys]) : [],
      };
    },
  };
}

function diffSnapshots(store: OpenMailStore, previous: Snapshot, next: Snapshot): Diff {
  const builder = createDiffBuilder();
  const labelsMayDiffer = previous.labels !== next.labels;
  const length = Math.max(previous.maxRowId, next.maxRowId) + 1;
  for (let rowId = 0; rowId < length; rowId += 1) {
    const before = stateAt(previous.states, rowId);
    const after = stateAt(next.states, rowId);
    const labelsBefore = labelsMayDiffer ? previous.labels.get(rowId) : undefined;
    const labelsAfter = labelsMayDiffer ? next.labels.get(rowId) : undefined;
    if (before === after && labelsBefore === labelsAfter) continue;
    builder.recordRow(
      rowId,
      before,
      after,
      labelsMayDiffer ? labelsBefore : previous.labels.get(rowId),
      labelsMayDiffer ? labelsAfter : next.labels.get(rowId),
      previous.globalIds[rowId],
      next.globalIds[rowId],
    );
  }
  const accountsChanged =
    previous.mailboxCounters.size !== next.mailboxCounters.size ||
    [...next.mailboxCounters.keys()].some((mailboxId) => !previous.mailboxCounters.has(mailboxId));
  return builder.finish(store, previous.mailboxCounters, next.mailboxCounters, accountsChanged);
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
  const labelPool = new Map<string, string>();
  const awaitingBody = new Map<number, number>();
  const triggers = yield* Queue.sliding<void>(1);
  const bodyWaitStarted = yield* Queue.sliding<void>(1);
  let lastCheckFinishedAt = 0;

  const check = database.readTransaction(
    database.use((store): Check => {
      const previous = current;
      const fingerprint = readFingerprint(store);
      if (previous !== null && previous.fingerprint === fingerprint.raw) {
        return { _tag: "unchanged" };
      }
      if (previous !== null) {
        const incremental = tryIncrementalDiff(store, previous, fingerprint, labelPool);
        if (incremental !== null) return { _tag: "changed", diff: incremental };
      }
      const next = readFullSnapshot(store, previous, fingerprint, labelPool);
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
