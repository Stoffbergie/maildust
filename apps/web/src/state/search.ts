import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

const SETTLE_MILLIS = 90;

export interface SearchState {
  readonly active: boolean;
  /** What is typed in the field. */
  readonly input: string;
  /** What the list searches for: the input once typing pauses. */
  readonly query: string;
  readonly everywhere: boolean;
}

export const searchAtom = Atom.make<SearchState>({
  active: false,
  input: "",
  query: "",
  everywhere: true,
}).pipe(Atom.keepAlive);

let settleTimer: ReturnType<typeof setTimeout> | undefined;

export function setSearchInput(input: string) {
  appAtomRegistry.update(searchAtom, (current) => ({ ...current, active: true, input }));
  clearTimeout(settleTimer);
  const trimmed = input.trim();
  if (trimmed === "") {
    appAtomRegistry.update(searchAtom, (current) => ({ ...current, query: "" }));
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
  appAtomRegistry.update(searchAtom, (current) => ({
    ...current,
    active: false,
    input: "",
    query: "",
  }));
}
