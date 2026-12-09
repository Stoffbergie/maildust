import type { ConversationSummary } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { getWindowActivity, subscribeWindowActivity } from "../lib/windowActivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { clearMessageResourceCaches } from "./messageResources";
import { conversationFamily, conversationViewKey, detailAtomFor, newestMessage } from "./reader";
import { resolvedSelectionAtom } from "./selection";

/** Rows above the keyboard's row that are warmed: the immediate neighbour above it. */
const ROWS_BEFORE = 1;
/** Rows below it: the next few rows in the direction of triage. */
const ROWS_AFTER = 4;
/** Drawn rows beyond focus warmed at once so large viewports do not pre-fetch dozens of bodies. */
const MAX_DRAWN_WARM = 6;
/** Conversations warmed at once, so the list and the network stay calm. */
const AT_ONCE = 2;
/** How long the list sits still before the rows it shows are warmed, so rows flown past are not. */
const STILL_MILLIS = 150;
/** How long the window sits unfocused before warm data is released to save memory. */
const BACKGROUND_TRIM_MILLIS = 15_000;
/**
 * The most message text kept warm, counted in characters of the messages' bodies. The oldest
 * warmed conversation is let go once it is over, so warming never grows with scrolling.
 */
const MAX_WARM_CHARACTERS = 400_000;
/** What one message in a conversation's list is counted as, beside the bodies. */
const SUMMARY_CHARACTERS = 600;

interface Held {
  readonly release: () => void;
  readonly size: number;
}

/** Warmed conversations, oldest first, each holding its data until it is let go. */
const held = new Map<string, Held>();
let heldCharacters = 0;
let queue: ReadonlyArray<ConversationSummary> = [];
const running = new Set<string>();
let urgent: ConversationSummary | null = null;
/** Changes when the place or search does, or warming stops, so work for what was left stops. */
let generation = 0;
/** Whether warming is running; work queued before it stopped does nothing. */
let isRunning = false;
/** True while the window is unfocused or hidden; suppresses new background warming until return. */
let isBackgrounded = false;

function warmKey(row: ConversationSummary): string {
  return `${row.conversationId}|${row.latest.id}`;
}

function letGo(key: string) {
  const entry = held.get(key);
  if (entry === undefined) return;
  held.delete(key);
  heldCharacters -= entry.size;
  entry.release();
}

/** Holds a conversation's data, unless it is larger than the whole limit on its own. */
function hold(key: string, release: () => void, size: number) {
  letGo(key);
  if (size > MAX_WARM_CHARACTERS) {
    release();
    return;
  }
  held.set(key, { release, size });
  heldCharacters += size;
  for (const oldest of held.keys()) {
    if (heldCharacters <= MAX_WARM_CHARACTERS) break;
    letGo(oldest);
  }
}

function touch(key: string) {
  const entry = held.get(key);
  if (entry === undefined) return;
  held.delete(key);
  held.set(key, entry);
}

/**
 * Loads a conversation and its newest message, which sizes that message's pictures and keeps its
 * style sheets and fonts, and holds them until the warm data is over its limit.
 */
async function warmOne(row: ConversationSummary, startedIn: number) {
  const listKey = appAtomRegistry.get(resolvedSelectionAtom).listKey;
  const conversationAtom = conversationFamily(conversationViewKey(row.conversationId, listKey));
  const releaseConversation = appAtomRegistry.mount(conversationAtom);
  const conversation = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, conversationAtom),
  );
  if (startedIn !== generation) {
    releaseConversation();
    return;
  }
  const fromServer = conversation._tag === "Success" ? conversation.value.messages : null;
  const detailAtom = detailAtomFor(newestMessage(row.latest, fromServer));
  const releaseDetail = appAtomRegistry.mount(detailAtom);
  const detail = await Effect.runPromiseExit(AtomRegistry.getResult(appAtomRegistry, detailAtom));
  if (startedIn !== generation) {
    releaseConversation();
    releaseDetail();
    return;
  }
  const body = detail._tag === "Success" ? detail.value.body : null;
  const size =
    (body?.html?.length ?? 0) +
    (body?.text?.length ?? 0) +
    (fromServer?.length ?? 0) * SUMMARY_CHARACTERS;
  hold(
    warmKey(row),
    () => {
      releaseConversation();
      releaseDetail();
    },
    size,
  );
}

function start(row: ConversationSummary) {
  const key = warmKey(row);
  running.add(key);
  const startedIn = generation;
  void warmOne(row, startedIn)
    .catch(() => undefined)
    .finally(() => {
      running.delete(key);
      pump();
    });
}

function nextRow(): ConversationSummary | undefined {
  const isWaiting = (row: ConversationSummary) =>
    !held.has(warmKey(row)) && !running.has(warmKey(row));
  if (urgent !== null) {
    const row = urgent;
    urgent = null;
    if (isWaiting(row)) return row;
  }
  const index = queue.findIndex(isWaiting);
  if (index === -1) return undefined;
  const row = queue[index];
  queue = queue.slice(index + 1);
  return row;
}

function pump() {
  if (!isRunning || isBackgrounded) return;
  while (running.size < AT_ONCE) {
    const row = nextRow();
    if (row === undefined) return;
    start(row);
  }
}

/** The rows around the keyboard's row, nearest the screen first. */
function rowsAroundFocus(): ReadonlyArray<ConversationSummary> {
  const { rows, focusIndex } = appAtomRegistry.get(resolvedSelectionAtom);
  if (focusIndex < 0) return [];
  const start = Math.max(0, focusIndex - ROWS_BEFORE);
  const end = Math.min(rows.length, focusIndex + ROWS_AFTER + 1);
  return rows.slice(start, end);
}

/** The list's rows currently visible in the viewport, top first (LegendList recycles DOM order). */
function drawnRows(): ReadonlyArray<ConversationSummary> {
  const pane = document.querySelector("[data-list-pane]");
  if (pane === null) return [];
  const paneRect = pane.getBoundingClientRect();
  const { rows } = appAtomRegistry.get(resolvedSelectionAtom);
  const byId = new Map<string, ConversationSummary>(rows.map((row) => [row.conversationId, row]));
  const visible: Array<{ readonly row: ConversationSummary; readonly top: number }> = [];
  for (const element of pane.querySelectorAll("[data-conversation-row]")) {
    const row = byId.get(element.getAttribute("data-conversation-id") ?? "");
    if (row === undefined) continue;
    const rect = element.getBoundingClientRect();
    if (rect.bottom <= paneRect.top || rect.top >= paneRect.bottom) continue;
    visible.push({ row, top: rect.top });
  }
  visible.sort((left, right) => left.top - right.top);
  return visible.slice(0, MAX_DRAWN_WARM).map((entry) => entry.row);
}

/**
 * Sets what is waiting to be warmed to the rows that still deserve it: those around the
 * keyboard's row and those drawn on screen. A row that scrolled away is no longer waited on,
 * and one already warm is kept a little longer.
 */
function refreshQueue() {
  if (!isRunning || isBackgrounded) return;
  const eligible = [...rowsAroundFocus(), ...drawnRows()];
  for (const row of eligible) touch(warmKey(row));
  const seen = new Set<string>();
  queue = eligible.filter((row) => {
    const key = warmKey(row);
    if (seen.has(key) || held.has(key) || running.has(key)) return false;
    seen.add(key);
    return true;
  });
  pump();
}

function rowUnderPointer(event: PointerEvent): ConversationSummary | null {
  const target = event.target as Element | null;
  const id = target?.closest?.("[data-conversation-row]")?.getAttribute("data-conversation-id");
  if (id === null || id === undefined) return null;
  const { rows } = appAtomRegistry.get(resolvedSelectionAtom);
  return rows.find((row) => row.conversationId === id) ?? null;
}

/**
 * Keeps warm the conversations around the keyboard's row and the rows the list shows once it
 * sits still, a few at a time, and warms a row first the moment the pointer goes down on it.
 * Asking for a message's pictures tells its sender, so only conversations in or near view are
 * warmed, never the whole mailbox. Warm data is held under a fixed size and let go oldest first;
 * leaving a place or a search drops what was waiting for it.
 */
export function startWarming(): () => void {
  isRunning = true;
  let listKey = appAtomRegistry.get(resolvedSelectionAtom).listKey;
  const onPointerDown = (event: PointerEvent) => {
    const row = rowUnderPointer(event);
    if (row === null) return;
    touch(warmKey(row));
    urgent = row;
    pump();
  };
  window.addEventListener("pointerdown", onPointerDown, true);
  let stillTimer: ReturnType<typeof setTimeout> | undefined;
  let trimTimer: ReturnType<typeof setTimeout> | undefined;
  const refreshOnceStill = () => {
    if (isBackgrounded) return;
    clearTimeout(stillTimer);
    stillTimer = setTimeout(refreshQueue, STILL_MILLIS);
  };
  const trimWarmData = () => {
    generation += 1;
    queue = [];
    urgent = null;
    for (const key of Array.from(held.keys())) letGo(key);
    clearMessageResourceCaches();
  };
  const scheduleBackgroundTrim = () => {
    isBackgrounded = true;
    clearTimeout(stillTimer);
    if (trimTimer !== undefined) return;
    trimTimer = setTimeout(() => {
      trimTimer = undefined;
      trimWarmData();
    }, BACKGROUND_TRIM_MILLIS);
  };
  const cancelBackgroundTrim = () => {
    isBackgrounded = false;
    clearTimeout(trimTimer);
    trimTimer = undefined;
    refreshOnceStill();
  };
  const initialActivity = getWindowActivity();
  if (!initialActivity.focused || initialActivity.hidden) scheduleBackgroundTrim();
  const stopActivity = subscribeWindowActivity((activity) => {
    if (!activity.focused || activity.hidden) scheduleBackgroundTrim();
    else cancelBackgroundTrim();
  });
  let focusedId: string | null | undefined;
  const stopWatching = appAtomRegistry.subscribe(
    resolvedSelectionAtom,
    (resolved) => {
      const nextFocusedId = resolved.focus?.conversationId ?? null;
      const listChanged = resolved.listKey !== listKey;
      const focusMoved = nextFocusedId !== focusedId;
      focusedId = nextFocusedId;
      if (listChanged) {
        listKey = resolved.listKey;
        generation += 1;
        queue = [];
        urgent = null;
      }
      if (listChanged || focusMoved) refreshQueue();
      else refreshOnceStill();
    },
    { immediate: true },
  );
  window.addEventListener("scroll", refreshOnceStill, true);
  return () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("scroll", refreshOnceStill, true);
    stopActivity();
    clearTimeout(stillTimer);
    clearTimeout(trimTimer);
    stopWatching();
    isRunning = false;
    isBackgrounded = false;
    trimWarmData();
  };
}
