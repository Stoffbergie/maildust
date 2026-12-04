import type { ConversationSummary } from "@maildust/contracts";

import { type ListSource, locationOf } from "./scopes";

/** Whether a list is an inbox, unified or one account's, which keeps the triage order. */
export function isInboxSource(source: ListSource): boolean {
  if (source._tag !== "scope") return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "inbox";
}

/** When an inbox row sorts: when it came back from a snooze, else its newest message. */
export function inboxSortTime(row: ConversationSummary): number {
  if (row.snooze !== undefined && row.snooze._tag !== "snoozed")
    return Date.parse(row.snooze.wakeAt);
  return Date.parse(row.latest.receivedAt);
}

/** Whether a row sits in the inbox's top group, which keeps the flagged conversations. */
export function isPinned(row: ConversationSummary): boolean {
  return row.isFlagged;
}

function comesBefore(left: ConversationSummary, right: ConversationSummary): number {
  const leftPinned = isPinned(left);
  if (leftPinned !== isPinned(right)) return leftPinned ? -1 : 1;
  const difference = inboxSortTime(right) - inboxSortTime(left);
  if (difference !== 0) return difference;
  return Number(right.latest.id) - Number(left.latest.id);
}

/**
 * The inbox's order: flagged conversations first, newest first, then everything else, newest
 * first by received time or by when it came back from a snooze. Rows already in order come back
 * as the same array.
 */
export function orderInbox(
  rows: ReadonlyArray<ConversationSummary>,
): ReadonlyArray<ConversationSummary> {
  let ordered = true;
  for (let index = 1; index < rows.length; index += 1) {
    const previous = rows[index - 1];
    const current = rows[index];
    if (previous !== undefined && current !== undefined && comesBefore(previous, current) > 0) {
      ordered = false;
      break;
    }
  }
  if (ordered) return rows;
  return [...rows].sort(comesBefore);
}

/** How many rows lead the inbox as its flagged group. */
export function pinnedCount(rows: ReadonlyArray<ConversationSummary>): number {
  const firstOrdinary = rows.findIndex((row) => !isPinned(row));
  return firstOrdinary === -1 ? rows.length : firstOrdinary;
}
