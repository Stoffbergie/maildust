import type { AccountId, Mailbox } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { shortAccountNames } from "../lib/accountNames";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { visibleMailboxesAtom } from "./mail";
import { accounts, scopeCounts } from "./mailData";
import { movedOutOfInbox, pendingActionsAtom } from "./pending";
import { pendingInboxShift, snoozeOverridesAtom } from "./snoozeOverrides";
import {
  PLACE_NAMES,
  type PlaceKind,
  type ScopeKey,
  currentScopeAtom,
  locationOf,
  placeScopeKey,
  withAccount,
} from "./scopes";
import { selectScope } from "./selection";

/** The places the app offers, in this order, each across every account. */
export const NAV_PLACES: ReadonlyArray<PlaceKind> = [
  "inbox",
  "snoozed",
  "archive",
  "drafts",
  "sent",
  "junk",
];

/** The letter after G that goes to each place. */
export const GO_KEYS: Readonly<Record<string, PlaceKind>> = {
  i: "inbox",
  z: "snoozed",
  e: "archive",
  d: "drafts",
  s: "sent",
  j: "junk",
};

export interface Split {
  readonly scopeKey: ScopeKey;
  readonly accountId: AccountId | null;
  readonly label: string;
  readonly unread: number;
}

function unreadIn(mailboxes: ReadonlyArray<Mailbox>, accountId: AccountId | null): number {
  return mailboxes
    .filter(
      (mailbox) =>
        mailbox.role === "inbox" && (accountId === null || mailbox.accountId === accountId),
    )
    .reduce((total, mailbox) => total + mailbox.unreadCount, 0);
}

/**
 * The tabs of the place the list shows: every account first, then one per account that has that
 * place. The Inbox tabs carry unread counts; a mailbox of its own has no tabs.
 */
export const splitsAtom = Atom.make((get): ReadonlyArray<Split> => {
  const location = locationOf(get(currentScopeAtom));
  if (location._tag === "mailbox") return [];
  const everyAccount = get(accounts.atom).value ?? [];
  const allMailboxes = get(visibleMailboxesAtom).value ?? [];
  const names = shortAccountNames(everyAccount);
  const place = location.place;
  const showCounts = place === "inbox";
  const withPlace = everyAccount.filter((account) => {
    if (place === "flagged" || place === "unread") return account.kind !== "local";
    if (place === "snoozed") {
      return allMailboxes.some(
        (mailbox) => mailbox.accountId === account.id && mailbox.role === "inbox",
      );
    }
    return allMailboxes.some(
      (mailbox) => mailbox.accountId === account.id && mailbox.role === place,
    );
  });
  const everything: Split = {
    scopeKey: placeScopeKey(place, null),
    accountId: null,
    label: "Everything",
    unread: showCounts ? unreadIn(allMailboxes, null) : 0,
  };
  return [
    everything,
    ...withPlace.map((account) => ({
      scopeKey: placeScopeKey(place, account.id),
      accountId: account.id,
      label: names.get(account.id) ?? account.name,
      unread: showCounts ? unreadIn(allMailboxes, account.id) : 0,
    })),
  ];
});

/** Tab and Shift-Tab: the next or previous split of the place the list shows, wrapping round. */
export function moveSplit(delta: number) {
  const splits = appAtomRegistry.get(splitsAtom);
  if (splits.length < 2) return;
  const current = appAtomRegistry.get(currentScopeAtom);
  const index = splits.findIndex((split) => split.scopeKey === current);
  const next = splits[(index + delta + splits.length) % splits.length];
  if (next !== undefined) selectScope(next.scopeKey);
}

/** Short, distinct names for the accounts. */
export const accountNamesAtom = Atom.make((get) =>
  shortAccountNames(get(accounts.atom).value ?? []),
);

/** Every address the owner sends from, lower-cased, to tell their own messages apart. */
export const ownAddressesAtom = Atom.make((get): ReadonlySet<string> => {
  const everyAccount = get(accounts.atom).value ?? [];
  return new Set(
    everyAccount.flatMap((account) =>
      account.identities.map((identity) => identity.address.trim().toLowerCase()),
    ),
  );
});

export interface PlaceEntry {
  readonly place: PlaceKind;
  readonly label: string;
  readonly count: number;
  /** Whether the count is unread mail, drawn in primary text, rather than a quiet total. */
  readonly countIsUnread: boolean;
}

function totalIn(mailboxes: ReadonlyArray<Mailbox>, role: Mailbox["role"]): number {
  return mailboxes
    .filter((mailbox) => mailbox.role === role)
    .reduce((total, mailbox) => total + mailbox.totalCount, 0);
}

/**
 * How many conversations the unified inbox and Snoozed hold now: the server's counts with moves
 * and snoozes still on their way already applied.
 */
export const triageCountsAtom = Atom.make((get) => {
  const counts = get(scopeCounts.atom);
  const value = counts.value;
  if (value === null) return { inbox: 0, snoozed: 0, nextWakeAt: null };
  const snoozeShift = pendingInboxShift(get(snoozeOverridesAtom), counts.requestedAt);
  const moved = movedOutOfInbox(
    get(pendingActionsAtom),
    get(visibleMailboxesAtom).value ?? [],
    counts.requestedAt,
  );
  return {
    inbox: Math.max(0, value.inbox + snoozeShift - moved),
    snoozed: Math.max(0, value.snoozed - snoozeShift),
    nextWakeAt: value.nextWakeAt,
  };
});

/**
 * The six places with their counts: Inbox counts the conversations in it, Snoozed the snoozed
 * ones, Drafts the drafts; the others none.
 */
export const placeEntriesAtom = Atom.make((get): ReadonlyArray<PlaceEntry> => {
  const allMailboxes = get(visibleMailboxesAtom).value ?? [];
  const triage = get(triageCountsAtom);
  return NAV_PLACES.map((place) => {
    if (place === "inbox") {
      return { place, label: PLACE_NAMES.inbox, count: triage.inbox, countIsUnread: false };
    }
    if (place === "snoozed") {
      return { place, label: PLACE_NAMES.snoozed, count: triage.snoozed, countIsUnread: false };
    }
    if (place === "drafts") {
      return {
        place,
        label: PLACE_NAMES.drafts,
        count: totalIn(allMailboxes, "drafts"),
        countIsUnread: false,
      };
    }
    return { place, label: PLACE_NAMES[place], count: 0, countIsUnread: false };
  });
});

export interface AccountEntry {
  readonly accountId: AccountId;
  readonly label: string;
  readonly unread: number;
}

/** Every account that receives mail, with its unread inbox count. */
export const accountEntriesAtom = Atom.make((get): ReadonlyArray<AccountEntry> => {
  const everyAccount = get(accounts.atom).value ?? [];
  const allMailboxes = get(visibleMailboxesAtom).value ?? [];
  const names = get(accountNamesAtom);
  return everyAccount
    .filter((account) => account.kind !== "local")
    .map((account) => ({
      accountId: account.id,
      label: names.get(account.id) ?? account.name,
      unread: unreadIn(allMailboxes, account.id),
    }));
});

/**
 * Narrows the place on screen to one account, or widens it back to every account when that
 * account is already the one shown. From a single mailbox it goes to that account's Inbox.
 */
export function chooseAccount(accountId: AccountId) {
  const current = appAtomRegistry.get(currentScopeAtom);
  const location = locationOf(current);
  if (location._tag === "mailbox") {
    selectScope(placeScopeKey("inbox", accountId));
    return;
  }
  const next = location.accountId === accountId ? null : accountId;
  selectScope(withAccount(current, next));
}

/** Goes to a place across every account. */
export function goToPlace(place: PlaceKind) {
  selectScope(placeScopeKey(place, null));
}

export function currentPlaceKey(): ScopeKey {
  return withAccount(appAtomRegistry.get(currentScopeAtom), null);
}
