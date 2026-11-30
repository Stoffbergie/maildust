import { commandById, moveScope } from "./commands";
import { revealListRow } from "./lib/listReveal";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { openDraftIdAtom } from "./state/compose";
import { endSearch, searchAtom } from "./state/search";
import { clearSelection, moveFocus, resolvedSelectionAtom, selectionAtom } from "./state/selection";
import { focusRegionAtom, paletteAtom, setFocusRegion, shortcutsOpenAtom } from "./state/ui";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function overlayOpen(): boolean {
  return (
    appAtomRegistry.get(paletteAtom).open ||
    appAtomRegistry.get(shortcutsOpenAtom) ||
    appAtomRegistry.get(openDraftIdAtom) !== null ||
    document.querySelector("[role=menu]") !== null
  );
}

function revealFocusedRow() {
  revealListRow(appAtomRegistry.get(resolvedSelectionAtom).focusIndex);
}

function run(event: KeyboardEvent, commandId: string) {
  const command = commandById(commandId);
  if (command === undefined) return;
  event.preventDefault();
  command.run();
  revealFocusedRow();
}

const PLAIN_KEYS: Record<string, string> = {
  j: "next",
  k: "previous",
  e: "archive",
  "#": "trash",
  Backspace: "trash",
  Delete: "trash",
  u: "toggle-read",
  s: "toggle-flag",
  v: "move",
  c: "new",
  r: "reply",
  a: "reply-all",
  f: "forward",
  "/": "search",
  "?": "shortcuts",
};

const MOD_KEYS: Record<string, string> = {
  n: "new",
  r: "reply",
  z: "undo",
  a: "select-all",
  f: "search",
  "1": "go-inbox",
  "2": "go-flagged",
  "3": "go-unread",
  ArrowUp: "first",
  ArrowDown: "last",
};

const MOD_SHIFT_KEYS: Record<string, string> = {
  r: "reply-all",
  f: "forward",
  u: "toggle-read",
  l: "toggle-flag",
};

function handleArrows(event: KeyboardEvent): boolean {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
  const delta = event.key === "ArrowDown" ? 1 : -1;
  event.preventDefault();
  if (event.altKey) {
    moveScope(delta);
    return true;
  }
  if (appAtomRegistry.get(focusRegionAtom) === "sidebar") {
    moveScope(delta);
    return true;
  }
  setFocusRegion("list");
  moveFocus(delta, event.shiftKey);
  revealFocusedRow();
  return true;
}

function handleEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape") return false;
  if (appAtomRegistry.get(searchAtom).active) {
    event.preventDefault();
    endSearch();
    return true;
  }
  if (appAtomRegistry.get(selectionAtom).ids.size > 1) {
    event.preventDefault();
    clearSelection();
    return true;
  }
  return false;
}

/** The app's keyboard map. Dialogs and text fields keep their own keys. */
export function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return;
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && !event.shiftKey && key === "k") {
    run(event, "palette");
    return;
  }
  if (overlayOpen()) return;
  if (mod && !event.shiftKey && key === "n") {
    run(event, "new");
    return;
  }
  if (isEditableTarget(event.target)) return;
  if (mod && event.shiftKey) {
    const commandId = MOD_SHIFT_KEYS[key];
    if (commandId !== undefined) run(event, commandId);
    return;
  }
  if (mod) {
    const commandId = MOD_KEYS[key];
    if (commandId !== undefined) run(event, commandId);
    return;
  }
  if (event.ctrlKey || event.metaKey) return;
  if (handleArrows(event)) return;
  if (handleEscape(event)) return;
  const commandId = PLAIN_KEYS[event.key] ?? PLAIN_KEYS[key];
  if (commandId === undefined) return;
  if (event.shiftKey && commandId !== "trash" && commandId !== "shortcuts") return;
  run(event, commandId);
}
