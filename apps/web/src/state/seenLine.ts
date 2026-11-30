import { useEffect, useState } from "react";

import { readUiState, writeUiState } from "../lib/uiState";
import type { ListKey } from "./scopes";

const SEEN_KEY = "place.seen";
const MAX_REMEMBERED = 40;

let seenByList: Map<ListKey, number> | null = null;

function remembered(): Map<ListKey, number> {
  if (seenByList !== null) return seenByList;
  const stored = readUiState(SEEN_KEY);
  const entries =
    typeof stored === "object" && stored !== null && !Array.isArray(stored)
      ? Object.entries(stored).flatMap(([listKey, at]) =>
          typeof at === "number" && Number.isFinite(at) ? [[listKey, at] as const] : [],
        )
      : [];
  seenByList = new Map(entries);
  return seenByList;
}

function isPlaceList(listKey: ListKey): boolean {
  return listKey.startsWith("scope|");
}

function noteSeen(listKey: ListKey) {
  const seen = remembered();
  seen.delete(listKey);
  seen.set(listKey, Date.now());
  writeUiState(SEEN_KEY, Object.fromEntries([...seen].slice(-MAX_REMEMBERED)));
}

/**
 * When the user last looked at a place's list, for the line between what arrived since and the
 * rest. A list notes the time when the user leaves it or leaves the app; coming back moves the line
 * to that moment. Null when the place was never looked at, so nothing is drawn.
 */
export function useSeenLine(listKey: ListKey): number | null {
  const [line, setLine] = useState(() => remembered().get(listKey) ?? null);
  useEffect(() => {
    if (!isPlaceList(listKey)) return;
    const leave = () => noteSeen(listKey);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") leave();
    };
    const comeBack = () => setLine(remembered().get(listKey) ?? null);
    window.addEventListener("blur", leave);
    window.addEventListener("focus", comeBack);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", comeBack);
      document.removeEventListener("visibilitychange", onVisibility);
      leave();
    };
  }, [listKey]);
  return isPlaceList(listKey) ? line : null;
}
