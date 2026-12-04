import type { AccountId } from "@maildust/contracts";

import { leadingAddress } from "../lib/addresses";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type ListState, listStateFamily, visibleListFamily } from "./lists";
import { NAV_PLACES, accountChoiceScope } from "./places";
import {
  type ListKey,
  type PlaceKind,
  type ScopeKey,
  currentScopeAtom,
  listKeyFor,
  placeScopeKey,
} from "./scopes";
import { type PrefetchOrder, prefetchSenderIcons } from "./senderIcons";

/** Rows whose sender icons are fetched ahead: more than a tall window shows on opening. */
const ICON_ROWS = 30;

/** Lists still loading their first page. */
const loading = new Set<ListKey>();
/** The list the pointer or keyboard was last on, whose icons go before any other prefetch. */
let wantedNext: ListKey | null = null;

function prefetchIcons(state: ListState, order: PrefetchOrder) {
  const addresses = state.rows.slice(0, ICON_ROWS).map((row) => leadingAddress(row).address);
  prefetchSenderIcons(addresses, 28, order);
}

/**
 * Loads a scope's first page, unless it is loaded already, then its first rows' sender icons. The
 * list stays loaded, and refreshed as mail changes, for as long as a list left on screen does; one
 * that failed to load is dropped, so opening it asks again.
 */
function prefetchScope(scopeKey: ScopeKey, order: PrefetchOrder) {
  const listKey = listKeyFor({ _tag: "scope", scopeKey });
  if (order === "next") wantedNext = listKey;
  if (loading.has(listKey)) return;
  const listAtom = visibleListFamily(listKey);
  const release = appAtomRegistry.mount(listAtom);
  const current = appAtomRegistry.get(listAtom);
  if (current.status !== "loading") {
    prefetchIcons(current, order);
    release();
    return;
  }
  loading.add(listKey);
  const stopWatching = appAtomRegistry.subscribe(listAtom, (state) => {
    if (state.status === "loading") return;
    stopWatching();
    loading.delete(listKey);
    prefetchIcons(state, wantedNext === listKey ? "next" : "later");
    release();
    if (state.status === "failed") {
      queueMicrotask(() => appAtomRegistry.refresh(listStateFamily(listKey)));
    }
  });
}

/** Readies a place across every account, the pointer or keyboard being on it. */
export function prefetchPlace(place: PlaceKind) {
  prefetchScope(placeScopeKey(place, null), "next");
}

/** Readies every place but the one on screen, after any place asked for directly. */
export function prefetchPlaces() {
  const onScreen = appAtomRegistry.get(currentScopeAtom);
  for (const place of NAV_PLACES) {
    const scopeKey = placeScopeKey(place, null);
    if (scopeKey !== onScreen) prefetchScope(scopeKey, "later");
  }
}

/** Readies what choosing an account would show. */
export function prefetchAccount(accountId: AccountId) {
  prefetchScope(accountChoiceScope(accountId), "next");
}
