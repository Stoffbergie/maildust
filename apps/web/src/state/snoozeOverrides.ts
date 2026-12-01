import type { ConversationId, ConversationSummary, SnoozeTarget } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { type ListSource, locationOf } from "./scopes";

const CONFIRMED_RETENTION_MILLIS = 60_000;

/** What a snooze command already did on screen before the server confirms it. */
type OverrideEffect = "hideFromInbox" | "hideFromSnoozed" | "unmark";

interface SnoozeOverride {
  readonly id: number;
  readonly effect: OverrideEffect;
  readonly conversationIds: ReadonlySet<ConversationId>;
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

/** The rows as they should look now, with snooze commands still on their way already applied. */
export function applySnoozeOverrides(
  rows: ReadonlyArray<ConversationSummary>,
  overrides: ReadonlyArray<SnoozeOverride>,
  source: ListSource,
  readStartedAt: number,
): ReadonlyArray<ConversationSummary> {
  const place = placeOf(source);
  if (place === null) return rows;
  const active = overrides.filter((override) => isActiveFor(override, readStartedAt));
  if (active.length === 0) return rows;
  const hidden = new Set<ConversationId>();
  const unmarked = new Set<ConversationId>();
  for (const override of active) {
    const hides =
      (place === "inbox" && override.effect === "hideFromInbox") ||
      (place === "snoozed" && override.effect === "hideFromSnoozed");
    for (const conversationId of override.conversationIds) {
      if (hides) hidden.add(conversationId);
      if (override.effect === "unmark") unmarked.add(conversationId);
    }
  }
  let changed = false;
  const visible: Array<ConversationSummary> = [];
  for (const row of rows) {
    if (hidden.has(row.conversationId)) {
      changed = true;
      continue;
    }
    if (unmarked.has(row.conversationId) && row.snooze?._tag === "returned") {
      changed = true;
      const { snooze: _dropped, ...ordinary } = row;
      visible.push(ordinary);
      continue;
    }
    visible.push(row);
  }
  return changed ? visible : rows;
}

/** How many conversations snooze commands still on their way move out of, or into, the inbox. */
export function pendingInboxShift(
  overrides: ReadonlyArray<SnoozeOverride>,
  readStartedAt: number,
): number {
  let shift = 0;
  for (const override of overrides) {
    if (!isActiveFor(override, readStartedAt)) continue;
    if (override.effect === "hideFromInbox") shift -= override.conversationIds.size;
    if (override.effect === "hideFromSnoozed") shift += override.conversationIds.size;
  }
  return shift;
}

export function targetOf(row: ConversationSummary): SnoozeTarget {
  return { conversationId: row.conversationId, keys: row.members.map((member) => member.key) };
}

export function addOverride(
  effect: OverrideEffect,
  rows: ReadonlyArray<ConversationSummary>,
): number {
  const id = nextOverrideId++;
  const conversationIds = new Set(rows.map((row) => row.conversationId));
  appAtomRegistry.update(snoozeOverridesAtom, (current) => [
    ...current,
    { id, effect, conversationIds, confirmedAt: null },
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
}

export function removeOverride(id: number) {
  appAtomRegistry.update(snoozeOverridesAtom, (current) =>
    current.filter((override) => override.id !== id),
  );
}
