import type { AccountId, InboxUnreadCount, Mailbox } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { shortAccountNames } from "../lib/accountNames";
import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { unsentDraftCountAtom } from "./draftMarkers";
import { visibleMailboxesAtom } from "./mail";
import { accounts, inboxUnread, scopeCounts } from "./mailData";
import { movedOutOfInbox, pendingActionsAtom } from "./pending";
import { scheduledCountAtom } from "./scheduledSends";
import { pendingCountShift, snoozeOverridesAtom } from "./snoozeOverrides";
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

function unreadIn(unread: InboxUnreadCount | null, accountId: AccountId | null): number {
  if (unread === null) return 0;
  if (accountId === null) return unread.conversations;
  return unread.accounts[accountId] ?? 0;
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
  const names = get(accountNamesAtom);
  const place = location.place;
  const showCounts = place === "inbox";
  const unread = get(inboxUnread.atom).value;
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
    unread: showCounts ? unreadIn(unread, null) : 0,
  };
  return [
    everything,
    ...withPlace.map((account) => ({
      scopeKey: placeScopeKey(place, account.id),
      accountId: account.id,
      label: names.get(account.id) ?? account.name,
      unread: showCounts ? unreadIn(unread, account.id) : 0,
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

const CUSTOM_NAMES_KEY = "accounts.names";

function savedCustomNames(): Readonly<Record<string, string>> {
  const stored = readUiState(CUSTOM_NAMES_KEY);
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return {};
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

const customAccountNamesAtom = Atom.make(savedCustomNames()).pipe(Atom.keepAlive);

/** Gives an account the owner's own name, or takes it away when the name is empty. */
export function renameAccount(accountId: AccountId, name: string) {
  const trimmed = name.trim();
  const next = { ...appAtomRegistry.get(customAccountNamesAtom) };
  if (trimmed === "") delete next[accountId];
  else next[accountId] = trimmed;
  appAtomRegistry.set(customAccountNamesAtom, next);
  writeUiState(CUSTOM_NAMES_KEY, next);
}

/** The owner's name for each account, or else a short, distinct one. */
export const accountNamesAtom = Atom.make((get) => {
  const custom = get(customAccountNamesAtom);
  const shortNames = shortAccountNames(get(accounts.atom).value ?? []);
  return new Map(
    [...shortNames].map(([accountId, name]) => [accountId, custom[accountId] ?? name] as const),
  );
});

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
  const snoozeShift = pendingCountShift(get(snoozeOverridesAtom), counts.requestedAt);
  const moved = movedOutOfInbox(
    get(pendingActionsAtom),
    get(visibleMailboxesAtom).value ?? [],
    counts.requestedAt,
  );
  return {
    inbox: Math.max(0, value.inbox + snoozeShift.inbox - moved),
    snoozed: Math.max(0, value.snoozed + snoozeShift.snoozed),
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
  const localDraftCount = get(unsentDraftCountAtom);
  const scheduledCount = get(scheduledCountAtom);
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
        count: totalIn(allMailboxes, "drafts") + localDraftCount + scheduledCount,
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
  const unread = get(inboxUnread.atom).value;
  const names = get(accountNamesAtom);
  return everyAccount
    .filter((account) => account.kind !== "local")
    .map((account) => ({
      accountId: account.id,
      label: names.get(account.id) ?? account.name,
      unread: unreadIn(unread, account.id),
    }));
});

/**
 * Narrows the place on screen to one account, or widens it back to every account when that
 * account is already the one shown. From a single mailbox it goes to that account's Inbox.
 */
export function chooseAccount(accountId: AccountId) {
  selectScope(accountChoiceScope(accountId));
}

/** Where choosing an account goes from the scope on screen. */
export function accountChoiceScope(accountId: AccountId): ScopeKey {
  const current = appAtomRegistry.get(currentScopeAtom);
  const location = locationOf(current);
  if (location._tag === "mailbox") return placeScopeKey("inbox", accountId);
  const next = location.accountId === accountId ? null : accountId;
  return withAccount(current, next);
}

/** Goes to a place across every account. */
export function goToPlace(place: PlaceKind) {
  selectScope(placeScopeKey(place, null));
}

export function currentPlaceKey(): ScopeKey {
  return withAccount(appAtomRegistry.get(currentScopeAtom), null);
}
