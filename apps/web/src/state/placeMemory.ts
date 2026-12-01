import type { ConversationId } from "@mailbridge/contracts";

import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type ListKey, type ScopeKey, currentScopeAtom, listKeyFor } from "./scopes";
import { selectionAtom } from "./selection";

const PLACE_KEY = "place";
const OPEN_KEY = "place.open";
const SCROLL_KEY = "place.scroll.two-line";
const MAX_REMEMBERED = 40;
const WRITE_DELAY_MILLIS = 400;

const scrollByList = new Map<ListKey, number>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringRecord(key: string): ReadonlyArray<readonly [string, string]> {
  const stored = readUiState(key);
  if (!isRecord(stored)) return [];
  return Object.entries(stored).flatMap(([name, value]) =>
    typeof value === "string" ? [[name, value] as const] : [],
  );
}

function readNumberRecord(key: string): ReadonlyArray<readonly [string, number]> {
  const stored = readUiState(key);
  if (!isRecord(stored)) return [];
  return Object.entries(stored).flatMap(([name, value]) =>
    typeof value === "number" && Number.isFinite(value) ? [[name, value] as const] : [],
  );
}

function isPlaceList(listKey: ListKey): boolean {
  return listKey.startsWith(listKeyFor({ _tag: "scope", scopeKey: "" }));
}

function latest<A>(entries: ReadonlyArray<readonly [string, A]>): Record<string, A> {
  return Object.fromEntries(entries.slice(-MAX_REMEMBERED));
}

interface PendingWrite {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly value: () => unknown;
}

const pendingWrites = new Map<string, PendingWrite>();

function writeSoon(key: string, value: () => unknown) {
  clearTimeout(pendingWrites.get(key)?.timer);
  const timer = setTimeout(() => {
    pendingWrites.delete(key);
    writeUiState(key, value());
  }, WRITE_DELAY_MILLIS);
  pendingWrites.set(key, { timer, value });
}

/** Writes what is still waiting, as the window goes away. */
function writeNow() {
  for (const [key, pending] of pendingWrites) {
    clearTimeout(pending.timer);
    writeUiState(key, pending.value());
  }
  pendingWrites.clear();
}

/** Where a place's list was scrolled to when it was last on screen, if it was. */
export function rememberedScroll(listKey: ListKey): number | undefined {
  return scrollByList.get(listKey);
}

/** Notes how far a place's list is scrolled, for coming back to it. */
export function rememberScroll(listKey: ListKey, offset: number) {
  if (!isPlaceList(listKey)) return;
  scrollByList.delete(listKey);
  scrollByList.set(listKey, Math.max(0, Math.round(offset)));
  writeSoon(SCROLL_KEY, () => latest([...scrollByList]));
}

/**
 * Each place remembers where the user was. The app reopens on the place and conversation it was
 * left on, and coming back to a place brings back its open conversation and scroll position.
 * Call once, before the first render.
 */
export function startPlaceMemory(): () => void {
  const place = readUiState(PLACE_KEY);
  if (typeof place === "string" && place !== "") {
    appAtomRegistry.set(currentScopeAtom, place as ScopeKey);
  }
  const openByList = readStringRecord(OPEN_KEY).filter(([listKey]) => isPlaceList(listKey));
  if (openByList.length > 0) {
    appAtomRegistry.update(selectionAtom, (current) => ({
      ...current,
      focusByList: new Map(openByList.map(([listKey, id]) => [listKey, id as ConversationId])),
    }));
  }
  for (const [listKey, offset] of readNumberRecord(SCROLL_KEY)) scrollByList.set(listKey, offset);

  const stopPlace = appAtomRegistry.subscribe(currentScopeAtom, (scopeKey) =>
    writeUiState(PLACE_KEY, scopeKey),
  );
  let lastFocus = appAtomRegistry.get(selectionAtom).focusByList;
  const stopFocus = appAtomRegistry.subscribe(selectionAtom, (selection) => {
    if (selection.focusByList === lastFocus) return;
    lastFocus = selection.focusByList;
    writeSoon(OPEN_KEY, () => latest([...lastFocus].filter(([listKey]) => isPlaceList(listKey))));
  });
  window.addEventListener("pagehide", writeNow);
  return () => {
    window.removeEventListener("pagehide", writeNow);
    stopPlace();
    stopFocus();
  };
}
