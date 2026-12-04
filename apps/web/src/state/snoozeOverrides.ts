import type { ConversationId, ConversationSummary, SnoozeTarget } from "@maildust/contracts";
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

/** The events the app's own snooze commands stand for, applied on screen before the server confirms them. */
type OverrideEvent = Extract<ThreadEventTag, "snoozedByOwner" | "wokenByOwner" | "openedByOwner">;

/** How many conversations the Inbox and Snoozed counts move by. */
interface CountShift {
  readonly inbox: number;
  readonly snoozed: number;
}

interface SnoozeOverride {
  readonly id: number;
  readonly event: OverrideEvent;
  readonly conversationIds: ReadonlySet<ConversationId>;
  /** How the command moves the counts, from where its rows were placed when it was sent. */
  readonly shift: CountShift;
  readonly confirmedAt: number | null;
}

/**
 * Snooze commands sent and not yet seen in a fresh read, laid over every read that started
 * before the server confirmed them, so a snoozed row leaves at once and never flickers back.
 */
export const snoozeOverridesAtom = Atom.make<ReadonlyArray<SnoozeOverride>>([]).pipe(
  Atom.keepAlive,
);

let nextOverrideId = 1;

function isActiveFor(override: SnoozeOverride, readStartedAt: number): boolean {
  return override.confirmedAt === null || override.confirmedAt > readStartedAt;
}

function placeOf(source: ListSource): "inbox" | "snoozed" | null {
  if (source._tag !== "scope") return null;
  const location = locationOf(source.scopeKey);
  if (location._tag !== "place") return null;
  if (location.place === "inbox" || location.place === "snoozed") return location.place;
  return null;
}

/**
 * Whether a list in this place shows the row with this status; lists elsewhere show every one. A
 * snooze command only applies to inbox mail, so the row is placed as if its mail is in the inbox.
 */
function isShownIn(
  place: "inbox" | "snoozed" | null,
  row: ConversationSummary,
  state: ThreadState,
): boolean {
  if (place === null) return true;
  return listOf(placementOf({ mail: "recentInbox", state, flagged: row.isFlagged })) === place;
}

/** The rows as they should look now, with snooze commands still on their way already applied. */
export function applySnoozeOverrides(
  rows: ReadonlyArray<ConversationSummary>,
  overrides: ReadonlyArray<SnoozeOverride>,
  source: ListSource,
  readStartedAt: number,
): ReadonlyArray<ConversationSummary> {
  const place = placeOf(source);
  const active = overrides.filter((override) => isActiveFor(override, readStartedAt));
  if (active.length === 0) return rows;
  let changed = false;
  const visible: Array<ConversationSummary> = [];
  for (const row of rows) {
    const before = stateOf(row.snooze);
    let after = before;
    let hidden = false;
    for (const override of active) {
      if (!override.conversationIds.has(row.conversationId)) continue;
      const stepped = stateAfter(before, override.event);
      if (!isShownIn(place, row, stepped)) hidden = true;
      else if (stepped !== before) after = stepped;
    }
    if (hidden) {
      changed = true;
      continue;
    }
    if (after === before) {
      visible.push(row);
      continue;
    }
    changed = true;
    const mark = markIn(after, row.snooze);
    if (mark !== undefined) {
      visible.push({ ...row, snooze: mark });
      continue;
    }
    const { snooze: _mark, ...unmarked } = row;
    visible.push(unmarked);
  }
  return changed ? visible : rows;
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
): CountShift {
  const byConversation = new Map(rows.map((row) => [row.conversationId, row]));
  const shownIn = listShownBy(source);
  let inbox = 0;
  let snoozed = 0;
  for (const row of byConversation.values()) {
    const facts = factsOfRow(row, row.isFlagged, "recentInbox");
    const before = shownIn ?? listOf(placementOf(facts));
    const after = listOf(placementOf({ ...facts, state: stateAfter(facts.state, event) }));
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
    if (!isActiveFor(override, readStartedAt)) continue;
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
): number {
  const id = nextOverrideId++;
  const conversationIds = new Set(rows.map((row) => row.conversationId));
  appAtomRegistry.update(snoozeOverridesAtom, (current) => [
    ...current,
    { id, event, conversationIds, shift: shiftOf(event, rows, source), confirmedAt: null },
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
