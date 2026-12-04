import {
  ConversationId,
  MAX_SNOOZE_KEYS,
  IsoDateTime,
  MessageKey,
  SnoozeReason,
  type ConversationSummary,
  type MailStoreUnavailableError,
  type SnoozeInput,
  type SnoozeRefusedError,
  type SnoozeMark,
} from "@maildust/contracts";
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
  state: Schema.Literals(["snoozed", "returned", "seen"]),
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
 * Whether the conversation got mail the entry has not seen: a message of it in an inbox that was
 * not one of its inbox messages when it was snoozed, however late Mail fetched it. When its newest
 * message arrived after the snooze, or after it came back, that counts too.
 */
export function hasNewMail(entry: SnoozeEntry, row: ConversationSummary): boolean {
  const known = new Set(entry.keys);
  if (row.members.some((member) => !known.has(member.key))) return true;
  if (known.has(row.latest.key)) return false;
  const since = entry.state === "snoozed" ? entry.snoozedAt : entry.wakeAt;
  return Date.parse(row.latest.receivedAt) > Date.parse(since);
}

/**
 * Whether new mail woke the conversation while all its inbox mail is older than where the inbox
 * starts, as when Mail syncs a reply late. Without a mark it would vanish from the inbox.
 */
export function wokeBelowStart(
  entry: SnoozeEntry,
  row: ConversationSummary,
  startsAt: string | null,
): boolean {
  if (startsAt === null || !hasNewMail(entry, row)) return false;
  return Date.parse(row.latest.receivedAt) < Date.parse(startsAt);
}

/**
 * The entry kept as back from a snooze, having seen the conversation's messages as they are now:
 * a snoozed one comes back at `nowIso`, a returned or seen one keeps when it came back and a seen
 * one stays seen.
 */
export function returnedAfterNewMail(
  entry: SnoozeEntry,
  row: ConversationSummary,
  nowIso: string,
): SnoozeEntry {
  const keys = [...new Set([...row.members.map((member) => member.key), ...entry.keys])];
  return {
    ...entry,
    state: entry.state === "seen" ? "seen" : "returned",
    wakeAt: entry.state === "snoozed" ? nowIso : entry.wakeAt,
    keys: keys.slice(0, MAX_SNOOZE_KEYS),
  };
}

/**
 * Maildust's own snooze state: the mail stays in the inbox on the server and on every other
 * device, and Maildust holds it back until its time. Kept on disk next to the search index.
 */
export class Snoozes extends Context.Service<
  Snoozes,
  {
    /** Every snoozed and returned conversation, as last saved. */
    readonly entries: Effect.Effect<ReadonlyArray<SnoozeEntry>>;
    /**
     * Applies a command once it is saved. A snooze is refused unless every target is in an inbox;
     * nothing changes when the book cannot be saved.
     */
    readonly apply: (
      input: SnoozeInput,
    ) => Effect.Effect<void, MailStoreUnavailableError | SnoozeRefusedError>;
  }
>()("@maildust/server/snooze/Snoozes") {}
