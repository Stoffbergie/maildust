import type { AccountId, SearchFilters } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

const SETTLE_MILLIS = 60;
const AUTOMATED_TOKEN_PATTERN = /(^|\s)is:(automated|people)(?=\s|$)/gi;

export interface SearchState {
  readonly active: boolean;
  /** What is typed in the field. */
  readonly input: string;
  /** What the list searches for: the text query once typing pauses, with `is:` tokens stripped. */
  readonly query: string;
  readonly everywhere: boolean;
  /** Narrowing the store applies; each one stacks with the others. */
  readonly senders: ReadonlyArray<string>;
  readonly accountId: AccountId | null;
  readonly hasAttachment: boolean;
  readonly unread: boolean;
  /** Chip-toggled automated filter: `true` for automated, `false` for people, `null` for any. */
  readonly automated: boolean | null;
  /** Automated filter parsed from `is:automated` or `is:people` inside `input`. */
  readonly queryAutomated: boolean | null;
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
  automated: null,
  queryAutomated: null,
};

export const searchAtom = Atom.make<SearchState>(IDLE).pipe(Atom.keepAlive);

let settleTimer: ReturnType<typeof setTimeout> | undefined;

function parseSearchInput(raw: string): {
  readonly query: string;
  readonly automated: boolean | null;
} {
  let automated: boolean | null = null;
  const withoutTokens = raw.replace(
    AUTOMATED_TOKEN_PATTERN,
    (_match, leading: string, kind: string) => {
      automated = kind.toLowerCase() === "automated";
      return leading;
    },
  );
  return {
    query: withoutTokens.replace(/\s+/g, " ").trim(),
    automated,
  };
}

export function effectiveAutomatedOf(search: SearchState): boolean | null {
  return search.automated ?? search.queryAutomated;
}

export function setSearchInput(input: string) {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, active: true, input }));
  clearTimeout(settleTimer);
  const parsed = parseSearchInput(input);
  if (parsed.query === "" && parsed.automated === null) {
    appAtomRegistry.update(searchAtom, (current) => {
      if (current.automated !== null) {
        return { ...current, query: "", queryAutomated: null };
      }
      return {
        ...current,
        query: "",
        senders: [],
        accountId: null,
        hasAttachment: false,
        unread: false,
        automated: null,
        queryAutomated: null,
      };
    });
    return;
  }
  settleTimer = setTimeout(() => {
    appAtomRegistry.update(searchAtom, (current) => ({
      ...current,
      query: parsed.query,
      queryAutomated: parsed.automated,
      ...(parsed.automated !== null ? { automated: null } : {}),
    }));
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

export function toggleAutomatedFilter(automated: boolean) {
  clearTimeout(settleTimer);
  appAtomRegistry.update(searchAtom, (current) => {
    const effective = effectiveAutomatedOf(current);
    const next = effective === automated ? null : automated;
    const cleaned = parseSearchInput(current.input).query;
    if (cleaned === "" && next === null) {
      return {
        ...current,
        input: "",
        query: "",
        senders: [],
        accountId: null,
        hasAttachment: false,
        unread: false,
        automated: null,
        queryAutomated: null,
      };
    }
    return {
      ...current,
      input: cleaned,
      query: cleaned,
      automated: next,
      queryAutomated: null,
    };
  });
}

export function searchFiltersOf(search: SearchState): SearchFilters {
  const automated = effectiveAutomatedOf(search);
  return {
    ...(search.senders.length === 0 ? {} : { senders: search.senders }),
    ...(search.accountId === null ? {} : { accountId: search.accountId }),
    ...(search.hasAttachment ? { hasAttachment: true } : {}),
    ...(search.unread ? { unread: true } : {}),
    ...(automated === null ? {} : { automated }),
  };
}

export function isSearching(search: SearchState): boolean {
  return search.active && (search.query !== "" || effectiveAutomatedOf(search) !== null);
}
