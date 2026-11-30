import type { AccountId, Mailbox } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { shortAccountNames } from "../lib/accountNames";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { visibleMailboxesAtom } from "./mail";
import { accounts } from "./mailData";
import {
  type PlaceKind,
  type ScopeKey,
  currentScopeAtom,
  locationOf,
  placeScopeKey,
  withAccount,
} from "./scopes";
import { selectScope } from "./selection";

/** The places the app offers, in this order, each across every account. */
export const NAV_PLACES: ReadonlyArray<PlaceKind> = ["inbox", "flagged", "drafts", "sent", "junk"];

/** The letter after G that goes to each place. */
export const GO_KEYS: Readonly<Record<string, PlaceKind>> = {
  i: "inbox",
  f: "flagged",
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

/** Goes to a place across every account. */
export function goToPlace(place: PlaceKind) {
  selectScope(placeScopeKey(place, null));
}

export function currentPlaceKey(): ScopeKey {
  return withAccount(appAtomRegistry.get(currentScopeAtom), null);
}
