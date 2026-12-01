import type { ConversationSummary, MessageDetail } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { conversationFamily, detailAtomFor, newestMessage } from "./reader";
import { resolvedSelectionAtom } from "./selection";

/** Rows above the keyboard's row that are warmed: the rest of the screen above it. */
const ROWS_BEFORE = 6;
/** Rows below it: the rest of the screen and about one screen beyond. */
const ROWS_AFTER = 24;
/** Conversations warmed at once, so the list and the network stay calm. */
const AT_ONCE = 3;
const IDLE_TIMEOUT_MILLIS = 300;
const MAX_WARMED = 400;

/** Conversations whose message, picture sizes and style sheets have been asked for. */
const warmed = new Set<string>();
const queue: Array<ConversationSummary> = [];
let running = 0;

function rememberWarmed(key: string) {
  warmed.add(key);
  const oldest = warmed.values().next();
  if (warmed.size > MAX_WARMED && oldest.done !== true) warmed.delete(oldest.value);
}

function warmKey(row: ConversationSummary): string {
  return `${row.conversationId}|${row.latest.id}`;
}

/** The style sheets and font files a message names, so they are in the cache when it opens. */
function resourcesOf(
  html: string,
): ReadonlyArray<{ readonly url: string; readonly kind: "style" | "font" }> {
  const found = new Map<string, "style" | "font">();
  for (const match of html.matchAll(/<link[^>]*href="(https:\/\/[^"]+)"[^>]*>/gi)) {
    if (/rel="stylesheet"/i.test(match[0]) && match[1] !== undefined) {
      found.set(match[1].replaceAll("&amp;", "&"), "style");
    }
  }
  for (const match of html.matchAll(/@import\s+(?:url\()?\s*["']?(https:\/\/[^"')\s;]+)/gi)) {
    if (match[1] !== undefined) found.set(match[1], "style");
  }
  for (const face of html.matchAll(/@font-face\s*\{[^}]{0,2000}\}/gi)) {
    for (const source of face[0].matchAll(/url\(\s*["']?(https:\/\/[^"')\s]+)/gi)) {
      if (source[1] !== undefined) found.set(source[1], "font");
    }
  }
  return [...found].map(([url, kind]) => ({ url, kind })).slice(0, 8);
}

function preload(url: string, kind: "style" | "font") {
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = kind;
  link.href = url;
  if (kind === "font") link.crossOrigin = "anonymous";
  const done = () => link.remove();
  link.addEventListener("load", done, { once: true });
  link.addEventListener("error", done, { once: true });
  document.head.append(link);
}

async function warmOne(row: ConversationSummary) {
  const conversation = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, conversationFamily(row.conversationId)),
  );
  const fromServer = conversation._tag === "Success" ? conversation.value.messages : [];
  const newest = newestMessage(row.latest, fromServer);
  const detail = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, detailAtomFor(newest)),
  );
  if (detail._tag !== "Success") return;
  warmResources(detail.value);
}

function warmResources(detail: MessageDetail) {
  const html = detail.body.html;
  if (html === null) return;
  for (const { url, kind } of resourcesOf(html)) preload(url, kind);
}

function whenIdle(work: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(work, { timeout: IDLE_TIMEOUT_MILLIS });
    return;
  }
  setTimeout(work, 0);
}

function pump() {
  while (running < AT_ONCE && queue.length > 0) {
    const row = queue.shift();
    if (row === undefined) return;
    running += 1;
    whenIdle(() => {
      void warmOne(row).finally(() => {
        running -= 1;
        pump();
      });
    });
  }
}

/**
 * Warms one conversation now: its newest message, the sizes of that message's pictures, and the
 * style sheets and fonts it names. Asking for a picture tells its sender, so only conversations
 * in or near view are warmed, never the whole mailbox.
 */
export function warmConversation(row: ConversationSummary, first = false) {
  const key = warmKey(row);
  if (warmed.has(key)) return;
  rememberWarmed(key);
  if (first) queue.unshift(row);
  else queue.push(row);
  pump();
}

function warmAroundFocus() {
  const { rows, focusIndex } = appAtomRegistry.get(resolvedSelectionAtom);
  if (focusIndex < 0) return;
  const start = Math.max(0, focusIndex - ROWS_BEFORE);
  const end = Math.min(rows.length, focusIndex + ROWS_AFTER + 1);
  for (const row of rows.slice(start, end)) warmConversation(row);
}

/** The conversations whose rows are on screen in the list now, top first. */
export const rowsInViewAtom = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);

function noteRowsInView() {
  const pane = document.querySelector("[data-list-pane]")?.getBoundingClientRect();
  if (pane === undefined) return;
  const inView: Array<string> = [];
  for (const element of document.querySelectorAll("[data-list-pane] [data-conversation-row]")) {
    const box = element.getBoundingClientRect();
    const id = element.getAttribute("data-conversation-id");
    if (id !== null && box.bottom > pane.top && box.top < pane.bottom) inView.push(id);
  }
  const current = appAtomRegistry.get(rowsInViewAtom);
  const unchanged =
    current.length === inView.length && current.every((id, index) => id === inView[index]);
  if (!unchanged) appAtomRegistry.set(rowsInViewAtom, inView);
}

/** The list's rows on screen and just beyond it: the ones its virtual list has drawn, top first. */
function warmDrawnRows() {
  noteRowsInView();
  const { rows } = appAtomRegistry.get(resolvedSelectionAtom);
  const byId = new Map<string, ConversationSummary>(rows.map((row) => [row.conversationId, row]));
  for (const element of document.querySelectorAll("[data-list-pane] [data-conversation-row]")) {
    const row = byId.get(element.getAttribute("data-conversation-id") ?? "");
    if (row !== undefined) warmConversation(row);
  }
}

function rowUnderPointer(event: PointerEvent): ConversationSummary | null {
  const target = event.target as Element | null;
  const id = target?.closest?.("[data-conversation-row]")?.getAttribute("data-conversation-id");
  if (id === null || id === undefined) return null;
  const { rows } = appAtomRegistry.get(resolvedSelectionAtom);
  return rows.find((row) => row.conversationId === id) ?? null;
}

/**
 * Keeps warm the conversations around the keyboard's row and the rows the list has drawn on
 * screen, top first and a few at a time in idle moments, and warms a row the moment the pointer
 * goes down on it.
 */
export function startWarming(): () => void {
  const onPointerDown = (event: PointerEvent) => {
    const row = rowUnderPointer(event);
    if (row !== null) warmConversation(row, true);
  };
  window.addEventListener("pointerdown", onPointerDown, true);
  const stopWatching = appAtomRegistry.subscribe(resolvedSelectionAtom, warmAroundFocus, {
    immediate: true,
  });
  let drawnPending = false;
  const drawnChanged = new MutationObserver(() => {
    if (drawnPending) return;
    drawnPending = true;
    whenIdle(() => {
      drawnPending = false;
      warmDrawnRows();
    });
  });
  drawnChanged.observe(document.body, { subtree: true, childList: true });
  let scrollPending = false;
  const onScroll = () => {
    if (scrollPending) return;
    scrollPending = true;
    whenIdle(() => {
      scrollPending = false;
      warmDrawnRows();
    });
  };
  window.addEventListener("scroll", onScroll, true);
  return () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("scroll", onScroll, true);
    stopWatching();
    drawnChanged.disconnect();
  };
}
