import { commandById, hasConversationTarget, isCommandAvailable, replyToFocused } from "./commands";
import { revealListRow } from "./lib/listReveal";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { openDraftIdAtom } from "./state/compose";
import { enlargedImageAtom } from "./state/messageView";
import { isQuestionOpen } from "./state/questions";
import { snippetDialogAtom } from "./state/snippets";
import { GO_KEYS, goToPlace } from "./state/places";
import { searchAtom } from "./state/search";
import { searchChipsAtom } from "./state/searchChips";
import {
  clearPicked,
  flushDeferredOpen,
  hasPicked,
  leaveSearch,
  moveFocus,
  openRowId,
  resolvedSelectionAtom,
} from "./state/selection";
import { snoozeMenuAtom } from "./state/snooze";
import {
  addToTypeAhead,
  beginTypeAhead,
  eraseFromTypeAhead,
  isTypingAhead,
} from "./state/typeAhead";
import { goPrefixAtom, paletteAtom, setGoPrefix, shortcutsOpenAtom } from "./state/ui";

const GO_PREFIX_MILLIS = 1_500;

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function panelOpen(): boolean {
  return (
    appAtomRegistry.get(paletteAtom).open ||
    appAtomRegistry.get(shortcutsOpenAtom) ||
    appAtomRegistry.get(snippetDialogAtom).open ||
    appAtomRegistry.get(snoozeMenuAtom).open ||
    appAtomRegistry.get(enlargedImageAtom) !== null ||
    isQuestionOpen() ||
    document.querySelector("[role=menu]") !== null
  );
}

export function overlayOpen(): boolean {
  return panelOpen() || appAtomRegistry.get(openDraftIdAtom) !== null;
}

function revealFocusedRow() {
  revealListRow(appAtomRegistry.get(resolvedSelectionAtom).focusIndex);
}

function moveStep(event: KeyboardEvent, delta: number) {
  event.preventDefault();
  moveFocus(delta, false, { repeat: event.repeat });
  revealFocusedRow();
}

function run(event: KeyboardEvent, commandId: string) {
  if (commandId === "next") {
    moveStep(event, 1);
    return;
  }
  if (commandId === "previous") {
    moveStep(event, -1);
    return;
  }
  flushDeferredOpen();
  const command = commandById(commandId);
  if (command === undefined) return;
  if (!isCommandAvailable(command)) return;
  event.preventDefault();
  command.run();
  revealFocusedRow();
}

const PLAIN_KEYS: Readonly<Record<string, string>> = {
  j: "next",
  k: "previous",
  o: "open",
  x: "pick",
  e: "done",
  h: "snooze",
  "!": "junk",
  s: "toggle-flag",
  u: "toggle-read",
  v: "move",
  z: "undo",
  c: "compose",
  r: "reply",
  a: "reply-all",
  f: "forward",
  m: "toggle-sidebar",
  y: "copy-code",
  b: "unsubscribe",
  w: "sweep-sender",
  t: "plain-reading",
  l: "open-action",
  "/": "search",
};

const SHIFT_KEYS: Readonly<Record<string, string>> = {
  J: "extend-down",
  K: "extend-up",
};

const MOD_KEYS: Readonly<Record<string, string>> = {
  n: "compose",
  z: "undo",
  a: "select-all",
  "\\": "toggle-sidebar",
  ArrowUp: "first",
  ArrowDown: "last",
};

let goPrefixTimer: ReturnType<typeof setTimeout> | undefined;

function startGoPrefix() {
  setGoPrefix(true);
  clearTimeout(goPrefixTimer);
  goPrefixTimer = setTimeout(() => setGoPrefix(false), GO_PREFIX_MILLIS);
}

function handleGoPrefix(event: KeyboardEvent, key: string): boolean {
  if (!appAtomRegistry.get(goPrefixAtom)) return false;
  clearTimeout(goPrefixTimer);
  setGoPrefix(false);
  event.preventDefault();
  const place = GO_KEYS[key];
  if (place !== undefined) goToPlace(place);
  return true;
}

function handleEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape") return false;
  event.preventDefault();
  if (appAtomRegistry.get(goPrefixAtom)) {
    setGoPrefix(false);
    return true;
  }
  if (hasPicked()) {
    clearPicked();
    return true;
  }
  if (appAtomRegistry.get(searchAtom).active) {
    leaveSearch();
    revealFocusedRow();
  }
  return true;
}

function handleArrows(event: KeyboardEvent): boolean {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return false;
  const down = event.key === "ArrowDown";
  if (event.shiftKey) run(event, down ? "extend-down" : "extend-up");
  else run(event, down ? "next" : "previous");
  return true;
}

function handleTab(event: KeyboardEvent): boolean {
  if (event.key !== "Tab") return false;
  run(event, event.shiftKey ? "previous-split" : "next-split");
  event.preventDefault();
  return true;
}

/**
 * Enter opens the selected row when it is not the open one, and otherwise replies to all. A held
 * Enter acts once.
 */
function handleEnter(event: KeyboardEvent): boolean {
  if (event.key !== "Enter") return false;
  if (event.repeat) {
    event.preventDefault();
    return true;
  }
  flushDeferredOpen();
  const { focus } = appAtomRegistry.get(resolvedSelectionAtom);
  const focusIsOpen = focus === null || focus.conversationId === openRowId();
  run(event, focusIsOpen ? "reply-all" : "open");
  return true;
}

function handleSearchChip(event: KeyboardEvent): boolean {
  if (!/^[1-9]$/.test(event.key)) return false;
  const chip = appAtomRegistry.get(searchChipsAtom)[Number(event.key) - 1];
  if (chip === undefined) return false;
  event.preventDefault();
  chip.toggle();
  return true;
}

/**
 * Typing to reply. A capital letter, typed with Shift and nothing else, starts a sentence: it
 * opens the composer with that letter in it. Lowercase letters stay single-key shortcuts, and
 * Shift with a symbol (!) or with J and K, which extend the selection, is a shortcut too.
 * Every key after the first goes into the reply.
 */
function isSentenceStart(event: KeyboardEvent): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  if (SHIFT_KEYS[event.key.toUpperCase()] !== undefined) return false;
  return event.key.length === 1 && /^\p{Lu}$/u.test(event.key);
}

function handleTypeToReply(event: KeyboardEvent): boolean {
  if (!isSentenceStart(event)) return false;
  flushDeferredOpen();
  if (hasPicked() || !hasConversationTarget()) return false;
  event.preventDefault();
  beginTypeAhead(event.key);
  replyToFocused("reply", "thoughtful", { instant: true });
  return true;
}

function handleTypeAhead(event: KeyboardEvent): boolean {
  if (!isTypingAhead() || panelOpen()) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key === "Backspace") {
    event.preventDefault();
    eraseFromTypeAhead();
    return true;
  }
  if (event.key.length !== 1) return false;
  event.preventDefault();
  addToTypeAhead(event.key);
  return true;
}

/**
 * The app's keyboard map. Dialogs, menus and text fields keep their own keys, and a first-run
 * screen keeps all of them, so Tab and Enter reach its buttons.
 */
export function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return;
  if (document.querySelector("[data-gate]") !== null) return;
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && !event.shiftKey && key === "k") {
    event.preventDefault();
    commandById("palette")?.run();
    return;
  }
  if (mod && event.altKey && !event.shiftKey && event.code === "KeyA") {
    event.preventDefault();
    commandById("change-theme")?.run();
    return;
  }
  if (handleTypeAhead(event)) return;
  if (overlayOpen()) return;
  if (isEditableTarget(event.target)) return;
  if (mod) {
    const commandId = MOD_KEYS[key];
    if (commandId !== undefined && !event.shiftKey) run(event, commandId);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (handleGoPrefix(event, key)) return;
  if (handleEscape(event)) return;
  if (handleTab(event)) return;
  if (handleArrows(event)) return;
  if (handleEnter(event)) return;
  if (handleSearchChip(event)) return;
  const shifted = event.shiftKey ? SHIFT_KEYS[event.key.toUpperCase()] : undefined;
  if (shifted !== undefined) {
    run(event, shifted);
    return;
  }
  if (handleTypeToReply(event)) return;
  if (!event.shiftKey && key === "g") {
    event.preventDefault();
    startGoPrefix();
    return;
  }
  const commandId = PLAIN_KEYS[event.key] ?? (event.shiftKey ? undefined : PLAIN_KEYS[key]);
  if (commandId === undefined) return;
  run(event, commandId);
}

const NAVIGATION_KEYS = new Set(["ArrowDown", "ArrowUp", "j", "J", "k", "K"]);

/** Commits a deferred conversation open the moment a held navigation key is released. */
export function handleGlobalKeyUp(event: KeyboardEvent) {
  if (NAVIGATION_KEYS.has(event.key)) flushDeferredOpen();
}
