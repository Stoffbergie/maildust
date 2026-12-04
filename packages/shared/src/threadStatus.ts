import {
  MAX_SNOOZE_KEYS,
  type ConversationSummary,
  type IsoDateTime,
  type MessageKey,
  type SnoozeMark,
  type SnoozeReason,
} from "@maildust/contracts";

/** A status Maildust keeps a record for: waiting under Snoozed, back and saying so, or back and opened since. */
export type HeldState = SnoozeMark["_tag"];

/** A thread's status. `none` is a thread Maildust keeps no record for. */
export type ThreadState = "none" | HeldState;

/** What Maildust keeps for a thread it holds, beside where to find the thread again. */
export interface ThreadHold {
  readonly state: HeldState;
  /** When it wakes while snoozed; when it came back once returned or seen. */
  readonly wakeAt: IsoDateTime;
  readonly reason: SnoozeReason;
  readonly snoozedAt: IsoDateTime;
  /** Its messages' keys as last seen, newest first. */
  readonly keys: ReadonlyArray<MessageKey>;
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
  | { readonly _tag: "wokenByOwner"; readonly at: IsoDateTime }
  | { readonly _tag: "openedByOwner" }
  | { readonly _tag: "cameDue" }
  | { readonly _tag: "cameDueOutsideInbox" }
  | { readonly _tag: "expiredUnopened" }
  | { readonly _tag: "newMail" }
  | {
      readonly _tag: "newMailBelowStart";
      readonly at: IsoDateTime;
      readonly keys: ReadonlyArray<MessageKey>;
    }
  | { readonly _tag: "leftInbox" };

export type ThreadEventTag = ThreadEvent["_tag"];

type Step = HeldState | "forget" | "unchanged";

const STEPS = {
  none: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "unchanged",
    wokenByOwner: "unchanged",
    openedByOwner: "unchanged",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "unchanged",
    newMail: "unchanged",
    newMailBelowStart: "unchanged",
    leftInbox: "unchanged",
  },
  snoozed: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "forget",
    wokenByOwner: "returned",
    openedByOwner: "unchanged",
    cameDue: "returned",
    cameDueOutsideInbox: "forget",
    expiredUnopened: "unchanged",
    newMail: "forget",
    newMailBelowStart: "returned",
    leftInbox: "unchanged",
  },
  returned: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "forget",
    wokenByOwner: "unchanged",
    openedByOwner: "seen",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "forget",
    newMail: "forget",
    newMailBelowStart: "returned",
    leftInbox: "forget",
  },
  seen: {
    snoozedByOwner: "snoozed",
    undoneByOwner: "forget",
    wokenByOwner: "unchanged",
    openedByOwner: "unchanged",
    cameDue: "unchanged",
    cameDueOutsideInbox: "unchanged",
    expiredUnopened: "unchanged",
    newMail: "forget",
    newMailBelowStart: "seen",
    leftInbox: "forget",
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

/** The record a step to `state` leaves, with whatever else the event sets. */
function heldAfter(
  current: ThreadHold | null,
  state: HeldState,
  event: ThreadEvent,
): ThreadHold | null {
  switch (event._tag) {
    case "snoozedByOwner":
      return {
        state,
        wakeAt: event.wakeAt,
        reason: event.reason,
        snoozedAt: event.at,
        keys: firstKeys(event.keys),
      };
    case "wokenByOwner":
      if (current === null) return null;
      return { ...current, state, wakeAt: event.at };
    case "newMailBelowStart": {
      if (current === null) return null;
      const keys = firstKeys([...event.keys, ...current.keys]);
      if (isHeldBack(current.state)) return { ...current, state, wakeAt: event.at, keys };
      return { ...current, state, keys };
    }
    case "undoneByOwner":
    case "openedByOwner":
    case "cameDue":
    case "cameDueOutsideInbox":
    case "expiredUnopened":
    case "newMail":
    case "leftInbox":
      if (current === null) return null;
      return { ...current, state };
    default:
      return event satisfies never;
  }
}

/** What an event does to a thread with this record, or with none: the next record, forget it, or nothing. */
export function transition(current: ThreadHold | null, event: ThreadEvent): ThreadChange {
  const step: Step = STEPS[current?.state ?? "none"][event._tag];
  if (step === "unchanged") return UNCHANGED;
  if (step === "forget") return FORGET;
  const hold = heldAfter(current, step, event);
  if (hold === null) return UNCHANGED;
  return { _tag: "hold", hold };
}

/** A kept record once the event happened, keeping its other fields; null once forgotten. */
export function holdAfter<Held extends ThreadHold>(current: Held, event: ThreadEvent): Held | null {
  const change = transition(current, event);
  switch (change._tag) {
    case "unchanged":
      return current;
    case "forget":
      return null;
    case "hold":
      return { ...current, ...change.hold };
    default:
      return change satisfies never;
  }
}

/** The status the table moves a thread to, for a copy that has the status but not the record. */
export function stateAfter(state: ThreadState, event: ThreadEventTag): ThreadState {
  const step: Step = STEPS[state][event];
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

/** Whether the thread says it is back, until it is opened or acted on. */
export function saysItIsBack(state: ThreadState): boolean {
  return READS[state].saysBack;
}

/** When an inbox row sorts: when it came back from a snooze, else its newest message. */
export function inboxSortTime(row: ConversationSummary): number {
  if (row.snooze !== undefined && isBack(row.snooze._tag)) return Date.parse(row.snooze.wakeAt);
  return Date.parse(row.latest.receivedAt);
}
