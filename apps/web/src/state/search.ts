import type { AccountId, SearchFilters } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

const SETTLE_MILLIS = 60;

export interface SearchState {
  readonly active: boolean;
  /** What is typed in the field. */
  readonly input: string;
  /** What the list searches for: the input once typing pauses for a moment. */
  readonly query: string;
  readonly everywhere: boolean;
  /** Narrowing the store applies; each one stacks with the others. */
  readonly senders: ReadonlyArray<string>;
  readonly accountId: AccountId | null;
  readonly hasAttachment: boolean;
  readonly unread: boolean;
}

const IDLE: SearchState = {
  active: false,
  input: "",
  query: "",
  everywhere: true,
  senders: [],
  accountId: null,
  hasAttachment: false,
  unread: false,
};

export const searchAtom = Atom.make<SearchState>(IDLE).pipe(Atom.keepAlive);

let settleTimer: ReturnType<typeof setTimeout> | undefined;

export function setSearchInput(input: string) {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, active: true, input }));
  clearTimeout(settleTimer);
  const trimmed = input.trim();
  if (trimmed === "") {
    appAtomRegistry.update(searchAtom, (current) => ({
      ...current,
      query: "",
      senders: [],
      accountId: null,
      hasAttachment: false,
      unread: false,
    }));
    return;
  }
  settleTimer = setTimeout(() => {
    appAtomRegistry.update(searchAtom, (current) => ({ ...current, query: trimmed }));
  }, SETTLE_MILLIS);
}

export function setSearchEverywhere(everywhere: boolean) {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, everywhere }));
}

export function startSearch() {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, active: true }));
}

export function endSearch() {
  clearTimeout(settleTimer);
  appAtomRegistry.set(searchAtom, IDLE);
}

export function toggleSenderFilter(address: string) {
  appAtomRegistry.update(searchAtom, (current) => {
    const has = current.senders.includes(address);
    const senders = has
      ? current.senders.filter((sender) => sender !== address)
      : [...current.senders, address];
    return { ...current, senders };
  });
}

export function toggleAccountFilter(accountId: AccountId) {
  appAtomRegistry.update(searchAtom, (current) => ({
    ...current,
    accountId: current.accountId === accountId ? null : accountId,
  }));
}

export function toggleAttachmentFilter() {
  appAtomRegistry.update(searchAtom, (current) => ({
    ...current,
    hasAttachment: !current.hasAttachment,
  }));
}

export function toggleUnreadFilter() {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, unread: !current.unread }));
}

export function searchFiltersOf(search: SearchState): SearchFilters {
  return {
    ...(search.senders.length === 0 ? {} : { senders: search.senders }),
    ...(search.accountId === null ? {} : { accountId: search.accountId }),
    ...(search.hasAttachment ? { hasAttachment: true } : {}),
    ...(search.unread ? { unread: true } : {}),
  };
}

export function isSearching(search: SearchState): boolean {
  return search.active && search.query !== "";
}
