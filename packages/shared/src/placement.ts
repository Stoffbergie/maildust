import type { ThreadState } from "./threadStatus.ts";

/**
 * Where a conversation's mail is, as the lists see it: in a server inbox since where the inbox
 * starts (or at all, with no start), in an inbox but all of it older than the start, in an
 * archive and no inbox, or in neither.
 */
export type MailPlace = "recentInbox" | "oldInbox" | "archiveOnly" | "elsewhere";

/** What decides where a conversation shows. */
export interface PlacementFacts {
  readonly mail: MailPlace;
  /** Its snooze status once its mail is accounted for. */
  readonly state: ThreadState;
  /** Whether a flag keeps it in the inbox. */
  readonly flagged: boolean;
}

/**
 * Where a conversation shows: held under Snoozed, in the inbox's Flagged group, in the inbox
 * back from a snooze, in the inbox as ordinary recent mail, under Settled, or in none of them.
 */
export type Placement = "snoozed" | "flagged" | "back" | "recent" | "settled" | "nowhere";

export type PlacementList = "inbox" | "snoozed" | "settled";

type ByFlag = { readonly plain: Placement; readonly flagged: Placement };

const PLACEMENTS = {
  recentInbox: {
    none: { plain: "recent", flagged: "flagged" },
    snoozed: { plain: "snoozed", flagged: "snoozed" },
    returned: { plain: "back", flagged: "flagged" },
    seen: { plain: "back", flagged: "flagged" },
  },
  oldInbox: {
    none: { plain: "settled", flagged: "flagged" },
    snoozed: { plain: "snoozed", flagged: "snoozed" },
    returned: { plain: "back", flagged: "flagged" },
    seen: { plain: "back", flagged: "flagged" },
  },
  archiveOnly: {
    none: { plain: "settled", flagged: "flagged" },
    snoozed: { plain: "settled", flagged: "flagged" },
    returned: { plain: "settled", flagged: "flagged" },
    seen: { plain: "settled", flagged: "flagged" },
  },
  elsewhere: {
    none: { plain: "nowhere", flagged: "flagged" },
    snoozed: { plain: "nowhere", flagged: "flagged" },
    returned: { plain: "nowhere", flagged: "flagged" },
    seen: { plain: "nowhere", flagged: "flagged" },
  },
} as const satisfies Record<MailPlace, Record<ThreadState, ByFlag>>;

/** Where a conversation's mail is, from its newest inbox message's time and whether it has archived mail. */
export function mailPlaceOf(
  mail: { readonly inboxNewestAt: number | null; readonly archived: boolean },
  startsAt: number | null,
): MailPlace {
  if (mail.inboxNewestAt !== null) {
    if (startsAt !== null && mail.inboxNewestAt < startsAt) return "oldInbox";
    return "recentInbox";
  }
  return mail.archived ? "archiveOnly" : "elsewhere";
}

/** Where a conversation with these facts shows. */
export function placementOf(facts: PlacementFacts): Placement {
  const byFlag: ByFlag = PLACEMENTS[facts.mail][facts.state];
  return facts.flagged ? byFlag.flagged : byFlag.plain;
}

const LISTS = {
  snoozed: "snoozed",
  flagged: "inbox",
  back: "inbox",
  recent: "inbox",
  settled: "settled",
  nowhere: null,
} as const satisfies Record<Placement, PlacementList | null>;

/** The list a conversation shows in, or null for none. */
export function listOf(placement: Placement): PlacementList | null {
  return LISTS[placement];
}

/**
 * Whether Settled shows it. A flagged conversation never shows there. With no inbox start Settled
 * also shows every other conversation with archived mail, wherever else it shows.
 */
export function showsInSettled(
  placement: Placement,
  context: {
    readonly archived: boolean;
    readonly startsAt: number | null;
    readonly flagged: boolean;
  },
): boolean {
  if (listOf(placement) === "settled") return true;
  if (context.flagged) return false;
  return context.startsAt === null && context.archived;
}
