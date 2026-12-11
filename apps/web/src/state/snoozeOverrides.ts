import type {
  AccountId,
  ConversationId,
  ConversationSummary,
  IsoDateTime,
  SnoozeMark,
  SnoozeReason,
  SnoozeTarget,
} from "@maildust/contracts";
import { type PlacementList, listOf, placementOf } from "@maildust/shared/placement";
import {
  type ThreadEventTag,
  type ThreadState,
  markIn,
  stateAfter,
  stateOf,
} from "@maildust/shared/threadStatus";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { inboxUnread, scopeCounts } from "./mailData";
import { factsOfRow } from "./rowPlacement";
import { type ListSource, locationOf } from "./scopes";

const CONFIRMED_RETENTION_MILLIS = 60_000;
const SNOOZE_FALLBACK_MILLIS = 5_000;

/** The events the app's own snooze commands stand for, applied on screen before the server confirms them. */
type OverrideEvent =
  | Extract<ThreadEventTag, "snoozedByOwner" | "wokenByOwner" | "openedByOwner" | "clearedByOwner">
  | "cancelledByOwner";

/** How many conversations the Inbox and Snoozed counts move by. */
interface CountShift {
  readonly inbox: number;
  readonly snoozed: number;
}

export interface SnoozeOverride {
  readonly id: number;
  readonly event: OverrideEvent;
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly conversationIds: ReadonlySet<ConversationId>;
  readonly mark?: SnoozeMark;
  /** How the command moves the counts, from where its rows were placed when it was sent. */
  readonly shift: CountShift;
  readonly confirmedAt: number | null;
}

/**
 * Snooze commands sent and not yet seen in a fresh read, laid over every read that started
 * before the server confirmed them, so snoozes and wakes show at once in both Inbox and Snoozed.
 */
export const snoozeOverridesAtom = Atom.make<ReadonlyArray<SnoozeOverride>>([]).pipe(
  Atom.keepAlive,
);

let nextOverrideId = 1;

function isCountActiveFor(override: SnoozeOverride, readStartedAt: number): boolean {
  return override.confirmedAt === null || override.confirmedAt > readStartedAt;
}

function isRowActiveFor(override: SnoozeOverride, readStartedAt: number): boolean {
  if (override.confirmedAt === null || override.confirmedAt > readStartedAt) return true;
  return readStartedAt - override.confirmedAt < SNOOZE_FALLBACK_MILLIS;
}

function scopePlace(
  source: ListSource,
): { readonly place: "inbox" | "snoozed"; readonly accountId: AccountId | null } | null {
  if (source._tag !== "scope") return null;
  const location = locationOf(source.scopeKey);
  if (location._tag !== "place") return null;
  if (location.place === "inbox" || location.place === "snoozed") {
    return { place: location.place, accountId: location.accountId };
  }
  return null;
}

function placeOf(source: ListSource): "inbox" | "snoozed" | null {
  return scopePlace(source)?.place ?? null;
}

function restoredMarkFor(
  override: Pick<SnoozeOverride, "rows">,
  conversationId: ConversationId,
): SnoozeMark | undefined {
  return override.rows.find((candidate) => candidate.conversationId === conversationId)?.snooze;
}

function stepState(
  before: ThreadState,
  currentMark: SnoozeMark | undefined,
  override: Pick<SnoozeOverride, "event" | "rows" | "mark">,
  conversationId: ConversationId,
): { readonly state: ThreadState; readonly mark: SnoozeMark | undefined } {
  if (override.event === "cancelledByOwner") {
    const restored = restoredMarkFor(override, conversationId);
    return { state: stateOf(restored), mark: restored };
  }
  return {
    state: stateAfter(before, override.event),
    mark: override.mark ?? currentMark,
  };
}

/**
 * Whether a list in this place shows the row with this status; lists elsewhere show every one.
 * Follow-up reminders (`noReply`) live outside the inbox when they have no inbox mail, so clearing
 * one removes it from the inbox and snoozing one from Sent places it in Snoozed.
 */
function isShownIn(
  place: "inbox" | "snoozed" | null,
  row: ConversationSummary,
  state: ThreadState,
  mark: SnoozeMark | undefined,
): boolean {
  if (place === null) return true;
  const isNoReply = mark?.reason._tag === "noReply" || row.snooze?.reason._tag === "noReply";
  if (isNoReply) {
    if (state === "snoozed") return place === "snoozed";
    if (state === "returned" || state === "seen") return place === "inbox";
    const facts = factsOfRow(row, row.isFlagged, "elsewhere");
    return listOf(placementOf({ ...facts, state: "none" })) === place;
  }
  return listOf(placementOf({ mail: "recentInbox", state, flagged: row.isFlagged })) === place;
}

function matchesAccount(row: ConversationSummary, accountId: AccountId | null): boolean {
  if (accountId === null) return true;
  return row.latest.accountId === accountId;
}

function applyMarkToRow(
  row: ConversationSummary,
  state: ThreadState,
  overrideMark: SnoozeMark | undefined,
): ConversationSummary {
  if (state === "none") {
    if (row.snooze === undefined) return row;
    const { snooze: _mark, ...unmarked } = row;
    return unmarked;
  }
  const base = overrideMark ?? row.snooze;
  const mark = markIn(state, base);
  if (mark !== undefined) return { ...row, snooze: mark };
  if (row.snooze === undefined) return row;
  const { snooze: _mark, ...unmarked } = row;
  return unmarked;
}

function wakeTimeOf(row: ConversationSummary): number {
  return row.snooze === undefined ? Number.MAX_SAFE_INTEGER : Date.parse(row.snooze.wakeAt);
}

function mergeSnoozedRows(
  visible: ReadonlyArray<ConversationSummary>,
  inserted: ReadonlyArray<ConversationSummary>,
): ReadonlyArray<ConversationSummary> {
  const merged = [...visible];
  for (const row of inserted) {
    const wakeAt = wakeTimeOf(row);
    const index = merged.findIndex((existing) => wakeAt < wakeTimeOf(existing));
    if (index === -1) merged.push(row);
    else merged.splice(index, 0, row);
  }
  return merged;
}

/** The rows as they should look now, with snooze commands still on their way already applied. */
export function applySnoozeOverrides(
  rows: ReadonlyArray<ConversationSummary>,
  overrides: ReadonlyArray<SnoozeOverride>,
  source: ListSource,
  readStartedAt: number,
): ReadonlyArray<ConversationSummary> {
  const target = scopePlace(source);
  const place = target?.place ?? null;
  const active = overrides.filter((override) => isRowActiveFor(override, readStartedAt));
  if (active.length === 0) return rows;
  let changed = false;
  const visible: Array<ConversationSummary> = [];
  const existingIds = new Set<ConversationId>();
  for (const row of rows) {
    const before = stateOf(row.snooze);
    let after = before;
    let lastMark: SnoozeMark | undefined = row.snooze;
    for (const override of active) {
      if (!override.conversationIds.has(row.conversationId)) continue;
      const stepped = stepState(after, lastMark, override, row.conversationId);
      after = stepped.state;
      lastMark = stepped.mark;
    }
    if (!isShownIn(place, row, after, lastMark)) {
      changed = true;
      continue;
    }
    existingIds.add(row.conversationId);
    if (after === before && lastMark === row.snooze) {
      visible.push(row);
      continue;
    }
    changed = true;
    visible.push(applyMarkToRow(row, after, lastMark));
  }

  if (target === null) return changed ? visible : rows;

  const candidates = new Map<
    ConversationId,
    { row: ConversationSummary; state: ThreadState; mark: SnoozeMark | undefined }
  >();
  for (const override of active) {
    for (const row of override.rows) {
      if (existingIds.has(row.conversationId)) continue;
      const prior = candidates.get(row.conversationId);
      const beforeState = prior?.state ?? stateOf(row.snooze);
      const beforeMark = prior?.mark ?? row.snooze;
      const stepped = stepState(beforeState, beforeMark, override, row.conversationId);
      candidates.set(row.conversationId, { row, state: stepped.state, mark: stepped.mark });
    }
  }

  const inserted: Array<ConversationSummary> = [];
  for (const { row, state, mark } of candidates.values()) {
    if (!matchesAccount(row, target.accountId)) continue;
    if (!isShownIn(target.place, row, state, mark)) continue;
    inserted.push(applyMarkToRow(row, state, mark));
  }

  if (inserted.length === 0) return changed ? visible : rows;
  if (target.place === "snoozed") return mergeSnoozedRows(visible, inserted);
  return [...inserted, ...visible];
}

/** The list a source shows, when it is one of those placement decides. */
function listShownBy(source: ListSource | null): PlacementList | null {
  if (source === null) return null;
  const place = placeOf(source);
  if (place !== null) return place;
  if (source._tag !== "scope") return null;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "archive" ? "settled" : null;
}

/**
 * How a command moves the counts: each row leaves the list it is placed in, or the list it was
 * taken from, for the one it lands in.
 */
function shiftOf(
  event: OverrideEvent,
  rows: ReadonlyArray<ConversationSummary>,
  source: ListSource | null,
  mark?: { readonly wakeAt: IsoDateTime; readonly reason: SnoozeReason },
): CountShift {
  const byConversation = new Map(rows.map((row) => [row.conversationId, row]));
  const shownIn = listShownBy(source);
  let inbox = 0;
  let snoozed = 0;
  for (const row of byConversation.values()) {
    const isNoReply = mark?.reason._tag === "noReply" || row.snooze?.reason._tag === "noReply";
    const facts = factsOfRow(row, row.isFlagged, isNoReply ? "elsewhere" : "recentInbox");
    const before = shownIn ?? listOf(placementOf(facts));
    const nextState =
      event === "cancelledByOwner" ? stateOf(row.snooze) : stateAfter(facts.state, event);
    let after: PlacementList | null;
    if (isNoReply && nextState === "snoozed") after = "snoozed";
    else if (isNoReply && (nextState === "returned" || nextState === "seen")) after = "inbox";
    else after = listOf(placementOf({ ...facts, state: nextState }));
    if (before === after) continue;
    if (before === "inbox") inbox -= 1;
    if (after === "inbox") inbox += 1;
    if (before === "snoozed") snoozed -= 1;
    if (after === "snoozed") snoozed += 1;
  }
  return { inbox, snoozed };
}

/** How snooze commands still on their way move the Inbox and Snoozed counts. */
export function pendingCountShift(
  overrides: ReadonlyArray<SnoozeOverride>,
  readStartedAt: number,
): CountShift {
  let inbox = 0;
  let snoozed = 0;
  for (const override of overrides) {
    if (!isCountActiveFor(override, readStartedAt)) continue;
    inbox += override.shift.inbox;
    snoozed += override.shift.snoozed;
  }
  return { inbox, snoozed };
}

export function targetOf(row: ConversationSummary): SnoozeTarget {
  return { conversationId: row.conversationId, keys: row.members.map((member) => member.key) };
}

/** Lays a snooze command over the lists; `source` is the list its rows were taken from, if any. */
export function addOverride(
  event: OverrideEvent,
  rows: ReadonlyArray<ConversationSummary>,
  source: ListSource | null,
  mark?: { readonly wakeAt: IsoDateTime; readonly reason: SnoozeReason },
): number {
  const id = nextOverrideId++;
  const conversationIds = new Set(rows.map((row) => row.conversationId));
  const snoozeMark: SnoozeMark | undefined =
    event === "snoozedByOwner" && mark !== undefined
      ? { _tag: "snoozed", wakeAt: mark.wakeAt, reason: mark.reason }
      : undefined;
  appAtomRegistry.update(snoozeOverridesAtom, (current) => [
    ...current,
    {
      id,
      event,
      rows,
      conversationIds,
      ...(snoozeMark === undefined ? {} : { mark: snoozeMark }),
      shift: shiftOf(event, rows, source, mark),
      confirmedAt: null,
    },
  ]);
  return id;
}

/** Marks an override confirmed, or drops it, and forgets confirmed ones older than a minute. */
export function settleOverride(id: number, confirmed: boolean) {
  const now = Date.now();
  appAtomRegistry.update(snoozeOverridesAtom, (current) =>
    current.flatMap((override) => {
      if (override.id === id) return confirmed ? [{ ...override, confirmedAt: now }] : [];
      const isOld =
        override.confirmedAt !== null && now - override.confirmedAt > CONFIRMED_RETENTION_MILLIS;
      return isOld ? [] : [override];
    }),
  );
  refreshCountsWhenSettled();
}

/**
 * Reads the Inbox, Snoozed and unread counts again, unless a snooze command is still on its way:
 * a read started then may or may not hold it already, so settling the command reads them instead.
 */
export function refreshCountsWhenSettled() {
  const isWaiting = appAtomRegistry
    .get(snoozeOverridesAtom)
    .some((override) => override.confirmedAt === null);
  if (isWaiting) return;
  void scopeCounts.refresh();
  void inboxUnread.refresh();
}

export function removeOverride(id: number) {
  appAtomRegistry.update(snoozeOverridesAtom, (current) =>
    current.filter((override) => override.id !== id),
  );
}
