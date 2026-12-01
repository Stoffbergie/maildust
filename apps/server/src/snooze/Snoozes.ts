import {
  ConversationId,
  IsoDateTime,
  MessageKey,
  SnoozeReason,
  type ConversationSummary,
  type MailStoreUnavailableError,
  type SnoozeInput,
  type SnoozeMark,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * One snoozed or returned conversation, found again by its messages' keys, newest first, so it
 * survives restarts, store resyncs and its messages' row ids changing. The conversation id is
 * the one last seen, kept only as a hint.
 */
export const SnoozeEntry = Schema.Struct({
  keys: Schema.Array(MessageKey),
  conversationId: ConversationId,
  state: Schema.Literals(["snoozed", "returned"]),
  wakeAt: IsoDateTime,
  reason: SnoozeReason,
  snoozedAt: IsoDateTime,
});
export type SnoozeEntry = typeof SnoozeEntry.Type;

/** The row mark an entry gives its conversation. */
export function markOf(entry: SnoozeEntry): SnoozeMark {
  return { _tag: entry.state, wakeAt: entry.wakeAt, reason: entry.reason };
}

/**
 * Whether the conversation got mail the entry has not seen: its newest message is not one the
 * owner snoozed and arrived after the snooze, or after it came back. That is ordinary new mail.
 */
export function hasNewMail(entry: SnoozeEntry, row: ConversationSummary): boolean {
  if (entry.keys.includes(row.latest.key)) return false;
  const since = entry.state === "snoozed" ? entry.snoozedAt : entry.wakeAt;
  return Date.parse(row.latest.receivedAt) > Date.parse(since);
}

/**
 * Mailbridge's own snooze state: the mail stays in the inbox on the server and on every other
 * device, and Mailbridge holds it back until its time. Kept on disk next to the search index.
 */
export class Snoozes extends Context.Service<
  Snoozes,
  {
    /** Every snoozed and returned conversation, as last saved. */
    readonly entries: Effect.Effect<ReadonlyArray<SnoozeEntry>>;
    readonly apply: (input: SnoozeInput) => Effect.Effect<void, MailStoreUnavailableError>;
  }
>()("@mailbridge/server/snooze/Snoozes") {}
