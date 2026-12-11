import {
  MAX_SNOOZE_KEYS,
  type ConversationId,
  type ConversationSummary,
  type IsoDateTime,
  type MessageKey,
  type SnoozeMark,
  type SnoozeReason,
} from "@maildust/contracts";

/** A status Maildust keeps a record for: waiting under Snoozed, back and saying so, or back without saying so. */
export type HeldState = SnoozeMark["_tag"];

/** A thread's status. `none` is a thread Maildust keeps no record for. */
export type ThreadState = "none" | HeldState;

/**
 * The status a snooze replaced, with the one before it, kept while the thread is snoozed so each
 * Undo can put the one before back.
 */
export interface PreviousHold {
  readonly state: HeldState;
  readonly wakeAt: IsoDateTime;
  readonly reason: SnoozeReason;
  readonly snoozedAt: IsoDateTime;
  readonly previous?: PreviousHold;
}

/** What Maildust keeps for a thread it holds, beside where to find the thread again. */
export interface ThreadHold extends PreviousHold {
  /** Its messages' keys as last seen, newest first. */
  readonly keys: ReadonlyArray<MessageKey>;
  /**
   * When the daily check first found a thread that is back in no inbox; gone once Maildust sees
   * it in one again.
   */
  readonly awaySince?: IsoDateTime;
}

/** A kept record with the conversation it was last seen in. */
export interface ThreadRecord extends ThreadHold {
  readonly conversationId: ConversationId;
}

/** Everything that can change a thread's status, named for what happened. */
export type ThreadEvent =
  | {
      readonly _tag: "snoozedByOwner";
      readonly wakeAt: IsoDateTime;
      readonly reason: SnoozeReason;
      readonly at: IsoDateTime;
      readonly keys: ReadonlyArray<MessageKey>;
    }
  | { readonly _tag: "undoneByOwner" }
  | { readonly _tag: "clearedByOwner" }
  | { readonly _tag: "wokenByOwner"; readonly at: IsoDateTime }
  | { readonly _tag: "openedByOwner" }
  | { readonly _tag: "cameDue"; readonly at: IsoDateTime }
  | { readonly _tag: "cameDueOutsideInbox" }
  | { readonly _tag: "expiredUnopened" }
  | { readonly _tag: "newMail" }
  | {
      readonly _tag: "newMailBelowStart";
      readonly at: IsoDateTime;
      readonly keys: ReadonlyArray<MessageKey>;
    }
  | { readonly _tag: "leftInbox" }
  | { readonly _tag: "absentTooLong" };

export type ThreadEventTag = ThreadEvent["_tag"];

type Step = HeldState | "forget" | "unchanged" | "restorePrevious";

const STEPS = {
  none: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "unchanged",
    clearedByOwner: "unchanged",
    wokenByOwner: "unchanged",
    openedByOwner: "unchanged",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "unchanged",
    newMail: "unchanged",
    newMailBelowStart: "unchanged",
    leftInbox: "unchanged",
    absentTooLong: "unchanged",
  },
  snoozed: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "restorePrevious",
    clearedByOwner: "forget",
    wokenByOwner: "returned",
    openedByOwner: "unchanged",
    cameDue: "returned",
    cameDueOutsideInbox: "forget",
    expiredUnopened: "unchanged",
    newMail: "forget",
    newMailBelowStart: "returned",
    leftInbox: "unchanged",
    absentTooLong: "unchanged",
  },
  returned: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "unchanged",
    clearedByOwner: "forget",
    wokenByOwner: "unchanged",
    openedByOwner: "seen",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "seen",
    newMail: "forget",
    newMailBelowStart: "returned",
    leftInbox: "unchanged",
    absentTooLong: "forget",
  },
  seen: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "unchanged",
    clearedByOwner: "forget",
    wokenByOwner: "unchanged",
    openedByOwner: "unchanged",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "unchanged",
    newMail: "forget",
    newMailBelowStart: "seen",
    leftInbox: "unchanged",
    absentTooLong: "forget",
  },
} as const satisfies Record<ThreadState, Record<ThreadEventTag, Step>>;

export type ThreadChange =
  | { readonly _tag: "unchanged" }
  | { readonly _tag: "forget" }
  | { readonly _tag: "hold"; readonly hold: ThreadHold };

const UNCHANGED: ThreadChange = { _tag: "unchanged" };
const FORGET: ThreadChange = { _tag: "forget" };

function firstKeys(keys: ReadonlyArray<MessageKey>): ReadonlyArray<MessageKey> {
  return [...new Set(keys)].slice(0, MAX_SNOOZE_KEYS);
}

/** As many statuses back as the app can undo. */
const MAX_REMEMBERED = 20;

function previousOf(hold: PreviousHold, depth = MAX_REMEMBERED): PreviousHold {
  const own: PreviousHold = {
    state: hold.state,
    wakeAt: hold.wakeAt,
    reason: hold.reason,
    snoozedAt: hold.snoozedAt,
  };
  if (hold.previous === undefined || depth <= 1) return own;
  return { ...own, previous: previousOf(hold.previous, depth - 1) };
}

/** The record without the status a snooze replaced, once it is no longer snoozed. */
function settledHold(hold: ThreadHold): ThreadHold {
  const { previous: _previous, ...rest } = hold;
  return rest;
}

/** The record a step to `state` leaves, with whatever else the event sets. */
function heldAfter(
  current: ThreadHold | null,
  state: HeldState,
  event: ThreadEvent,
): ThreadHold | null {
  switch (event._tag) {
    case "snoozedByOwner": {
      const hold: ThreadHold = {
        state,
        wakeAt: event.wakeAt,
        reason: event.reason,
        snoozedAt: event.at,
        keys: firstKeys(event.keys),
      };
      if (current === null) return hold;
      return { ...hold, previous: previousOf(current) };
    }
    case "wokenByOwner":
    case "cameDue":
      if (current === null) return null;
      return { ...settledHold(current), state, wakeAt: event.at };
    case "newMailBelowStart": {
      if (current === null) return null;
      const keys = firstKeys([...event.keys, ...current.keys]);
      const { awaySince: _awaySince, ...inInbox } = settledHold(current);
      return { ...inInbox, state, wakeAt: event.at, keys };
    }
    case "undoneByOwner":
    case "clearedByOwner":
    case "openedByOwner":
    case "cameDueOutsideInbox":
    case "expiredUnopened":
    case "newMail":
    case "leftInbox":
    case "absentTooLong":
      if (current === null) return null;
      return { ...settledHold(current), state };
    default:
      return event satisfies never;
  }
}

/** What an event does to a thread with this record, or with none: the next record, forget it, or nothing. */
export function transition(current: ThreadHold | null, event: ThreadEvent): ThreadChange {
  const step: Step = STEPS[current?.state ?? "none"][event._tag];
  if (step === "unchanged") return UNCHANGED;
  if (step === "forget") return FORGET;
  if (step === "restorePrevious") {
    if (current?.previous === undefined) return FORGET;
    return { _tag: "hold", hold: { ...current.previous, keys: current.keys } };
  }
  const hold = heldAfter(current, step, event);
  if (hold === null) return UNCHANGED;
  return { _tag: "hold", hold };
}

/** A kept record once the event happened, in the same conversation; null once forgotten. */
export function holdAfter(current: ThreadRecord, event: ThreadEvent): ThreadRecord | null {
  const change = transition(current, event);
  switch (change._tag) {
    case "unchanged":
      return current;
    case "forget":
      return null;
    case "hold":
      return { conversationId: current.conversationId, ...change.hold };
    default:
      return change satisfies never;
  }
}

/** How long a thread that is back may be in no inbox before Maildust forgets it. */
const ABSENT_TOO_LONG_MILLIS = 30 * 24 * 3_600_000;

/**
 * A kept record once the daily check looked for its thread in the inboxes. Found in one, it no
 * longer notes when it was away; found in none, it notes when that was first seen, and 30 days
 * later it is forgotten. Only threads that are back are looked for: a snoozed one away from the
 * inbox ends when it comes due.
 */
export function holdAfterAbsenceCheck(
  current: ThreadRecord,
  isInInbox: boolean,
  nowIso: IsoDateTime,
): ThreadRecord | null {
  if (!isBack(current.state)) return current;
  if (isInInbox) {
    if (current.awaySince === undefined) return current;
    const { awaySince: _awaySince, ...inInbox } = current;
    return inInbox;
  }
  if (current.awaySince === undefined) return { ...current, awaySince: nowIso };
  const awayMillis = Date.parse(nowIso) - Date.parse(current.awaySince);
  if (awayMillis < ABSENT_TOO_LONG_MILLIS) return current;
  return holdAfter(current, { _tag: "absentTooLong" });
}

/**
 * The status the table moves a thread to, for a copy that has the status but not the record. Undo
 * is left out: what it restores is only in the record.
 */
export function stateAfter(
  state: ThreadState,
  event: Exclude<ThreadEventTag, "undoneByOwner">,
): ThreadState {
  const step = STEPS[state][event];
  if (step === "unchanged") return state;
  if (step === "forget") return "none";
  return step;
}

/** The row mark a record gives its thread. */
export function markOf(hold: ThreadHold): SnoozeMark {
  return { _tag: hold.state, wakeAt: hold.wakeAt, reason: hold.reason };
}

/** A row mark moved to another status, keeping its times; a thread with no status has no mark. */
export function markIn(state: ThreadState, mark: SnoozeMark | undefined): SnoozeMark | undefined {
  if (state === "none" || mark === undefined) return undefined;
  return { ...mark, _tag: state };
}

export function stateOf(mark: SnoozeMark | undefined): ThreadState {
  return mark?._tag ?? "none";
}

const READS = {
  none: { heldBack: false, back: false, saysBack: false },
  snoozed: { heldBack: true, back: false, saysBack: false },
  returned: { heldBack: false, back: true, saysBack: true },
  seen: { heldBack: false, back: true, saysBack: false },
} as const satisfies Record<
  ThreadState,
  { readonly heldBack: boolean; readonly back: boolean; readonly saysBack: boolean }
>;

/** Whether the thread is held back from the Inbox and waits under Snoozed. */
export function isHeldBack(state: ThreadState): boolean {
  return READS[state].heldBack;
}

/** Whether the thread is back from a snooze, labelled or not: it stays in the Inbox where it came back. */
export function isBack(state: ThreadState): boolean {
  return READS[state].back;
}

/** Whether the thread says it is back, until it is opened or acted on, or for 30 days. */
export function saysItIsBack(state: ThreadState): boolean {
  return READS[state].saysBack;
}

/** When an inbox row sorts: when it came back from a snooze, else its newest message. */
export function inboxSortTime(row: ConversationSummary): number {
  if (row.snooze !== undefined && isBack(row.snooze._tag)) return Date.parse(row.snooze.wakeAt);
  return Date.parse(row.latest.receivedAt);
}
