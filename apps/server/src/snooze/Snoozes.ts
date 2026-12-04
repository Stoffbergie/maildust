import {
  ConversationId,
  IsoDateTime,
  MessageKey,
  SnoozeReason,
  type ConversationSummary,
  type MailStoreUnavailableError,
  type SnoozeInput,
  type SnoozeRefusedError,
  type SnoozeTarget,
} from "@maildust/contracts";
import { type ThreadEvent, holdAfter, isHeldBack } from "@maildust/shared/threadStatus";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

interface SavedPrevious {
  readonly state: "snoozed" | "returned" | "seen";
  readonly wakeAt: string;
  readonly reason: SnoozeReason;
  readonly snoozedAt: string;
  readonly previous?: SavedPrevious;
}

interface SavedPreviousEncoded {
  readonly state: "snoozed" | "returned" | "seen";
  readonly wakeAt: string;
  readonly reason: typeof SnoozeReason.Encoded;
  readonly snoozedAt: string;
  readonly previous?: SavedPreviousEncoded;
}

/** The status a snooze replaced, with the ones before it. */
const SavedPrevious: Schema.Codec<SavedPrevious, SavedPreviousEncoded> = Schema.Struct({
  state: Schema.Literals(["snoozed", "returned", "seen"]),
  wakeAt: IsoDateTime,
  reason: SnoozeReason,
  snoozedAt: IsoDateTime,
  previous: Schema.optionalKey(
    Schema.suspend((): Schema.Codec<SavedPrevious, SavedPreviousEncoded> => SavedPrevious),
  ),
});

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
  /** The statuses the snooze replaced, latest first, so each Undo can put one back. Older files have none. */
  previous: Schema.optionalKey(SavedPrevious),
  /** When the daily check first found a thread that is back in no inbox. Older files have none. */
  awaySince: Schema.optionalKey(IsoDateTime),
});
export type SnoozeEntry = typeof SnoozeEntry.Type;

/** A conversation's record before a command, and the one the command left; null for none. */
export interface SnoozeChange {
  readonly replaced: SnoozeEntry | null;
  readonly left: SnoozeEntry | null;
}

/** The record kept for a conversation: the first one sharing a key with it, or null. */
export function entryFor(
  entries: ReadonlyArray<SnoozeEntry>,
  target: SnoozeTarget,
): SnoozeEntry | null {
  const keys = new Set(target.keys);
  return entries.find((entry) => entry.keys.some((key) => keys.has(key))) ?? null;
}

/** Whether two records are the same snooze in the same status over the same messages, or both none. */
export function isSameEntry(left: SnoozeEntry | null, right: SnoozeEntry | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.state === right.state &&
    left.wakeAt === right.wakeAt &&
    left.snoozedAt === right.snoozedAt &&
    left.keys.length === right.keys.length &&
    left.keys.every((key, index) => key === right.keys[index])
  );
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
  const since = isHeldBack(entry.state) ? entry.snoozedAt : entry.wakeAt;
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
 * What the conversation's rows in an inbox show happened to the entry's mail, if anything: new
 * mail older than where the inbox starts, the mail gone from every inbox, or new mail.
 */
function mailEventOf(
  entry: SnoozeEntry,
  rows: ReadonlyArray<ConversationSummary>,
  startsAt: string | null,
  nowIso: string,
): ThreadEvent | null {
  const belowStart = rows.find((row) => wokeBelowStart(entry, row, startsAt));
  if (belowStart !== undefined) {
    return {
      _tag: "newMailBelowStart",
      at: nowIso,
      keys: belowStart.members.map((member) => member.key),
    };
  }
  if (rows.length === 0) return { _tag: "leftInbox" };
  if (rows.some((row) => hasNewMail(entry, row))) return { _tag: "newMail" };
  return null;
}

/** The entry once what happened to its mail is applied: the same entry when nothing did, null once forgotten. */
export function afterMail(
  entry: SnoozeEntry,
  rows: ReadonlyArray<ConversationSummary>,
  startsAt: string | null,
  nowIso: string,
): SnoozeEntry | null {
  const event = mailEventOf(entry, rows, startsAt, nowIso);
  if (event === null) return entry;
  return holdAfter(entry, event);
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
     * Applies a command once it is saved, and gives each target's record before and after it. A
     * snooze is refused unless every target is in an inbox; nothing changes when the book cannot
     * be saved.
     */
    readonly apply: (
      input: SnoozeInput,
    ) => Effect.Effect<ReadonlyArray<SnoozeChange>, MailStoreUnavailableError | SnoozeRefusedError>;
    /**
     * Puts back the record a change replaced, or none, while the record the change left is still
     * the conversation's. Whether it did.
     */
    readonly restore: (input: {
      readonly target: SnoozeTarget;
      readonly left: SnoozeEntry | null;
      readonly replaced: SnoozeEntry | null;
    }) => Effect.Effect<boolean, SnoozeRefusedError>;
  }
>()("@maildust/server/snooze/Snoozes") {}
