import type { ConversationSummary } from "@maildust/contracts";

/** When a row sorts among loaded rows: when it was settled in Maildust, else its newest message. */
export function rowTime(row: ConversationSummary): number {
  return Date.parse(row.settledAt ?? row.latest.receivedAt);
}

/** Whether `left` sorts ahead of `right` in non-inbox lists. */
export function isNewer(left: ConversationSummary, right: ConversationSummary): boolean {
  const leftTime = rowTime(left);
  const rightTime = rowTime(right);
  if (leftTime !== rightTime) return leftTime > rightTime;
  const leftSettled = left.settledAt !== undefined;
  if (leftSettled !== (right.settledAt !== undefined)) return leftSettled;
  return Number(left.latest.id) > Number(right.latest.id);
}
