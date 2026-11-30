import { appliesIn, commandById, type CommandContext, hasConversationTarget } from "./commands";
import { revealListRow } from "./lib/listReveal";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { openDraftIdAtom } from "./state/compose";
import { GO_KEYS, goToPlace } from "./state/places";
import { searchChipsAtom } from "./state/searchChips";
import { endSearch, searchAtom } from "./state/search";
import {
  clearPicked,
  closeConversation,
  hasPicked,
  readingAtom,
  resolvedSelectionAtom,
} from "./state/selection";
import { addToTypeAhead, beginTypeAhead, eraseFromTypeAhead, isTypingAhead } from "./state/typeAhead";
import {
  fromPickerAtom,
  goPrefixAtom,
  navPanelAtom,
  paletteAtom,
  setGoPrefix,
  shortcutsOpenAtom,
} from "./state/ui";
import { replyToFocused } from "./commands";

const GO_PREFIX_MILLIS = 1_500;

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
    appAtomRegistry.get(navPanelAtom) !== "closed" ||
    appAtomRegistry.get(fromPickerAtom) !== null ||
    appAtomRegistry.get(openDraftIdAtom) !== null ||
    document.querySelector("[role=menu]") !== null
  );
}

function currentContext(): CommandContext {
  return appAtomRegistry.get(readingAtom) === null ? "list" : "reading";
}

function revealFocusedRow() {
  revealListRow(appAtomRegistry.get(resolvedSelectionAtom).focusIndex);
}

function run(event: KeyboardEvent, commandId: string) {
  const command = commandById(commandId);
  if (command === undefined) return;
  if (!appliesIn(command, currentContext())) return;
  if (command.needsConversation === true && !hasConversationTarget()) return;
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
  "#": "trash",
  Backspace: "trash",
  Delete: "trash",
  s: "toggle-flag",
  u: "toggle-read",
  v: "move",
  z: "undo",
  c: "compose",
  r: "reply",
  a: "reply-all",
  f: "forward",
  m: "places",
  "/": "search",
  "?": "shortcuts",
};

const MOD_KEYS: Readonly<Record<string, string>> = {
  n: "compose",
  z: "undo",
  a: "select-all",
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
  if (appAtomRegistry.get(readingAtom) !== null) {
    closeConversation();
    revealFocusedRow();
    return true;
  }
  if (appAtomRegistry.get(searchAtom).active) endSearch();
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
 * opens the reply with that letter in it. Lowercase letters stay single-key shortcuts, and Shift
 * with a symbol (# or ?) is a shortcut too. Every key after the first goes into the reply.
 */
function isSentenceStart(event: KeyboardEvent): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  return event.key.length === 1 && /^\p{Lu}$/u.test(event.key);
}

function handleTypeToReply(event: KeyboardEvent): boolean {
  if (!isSentenceStart(event)) return false;
  if (hasPicked() || !hasConversationTarget()) return false;
  event.preventDefault();
  beginTypeAhead(event.key);
  replyToFocused("reply");
  return true;
}

function handleTypeAhead(event: KeyboardEvent): boolean {
  if (!isTypingAhead()) return false;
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

/** The app's keyboard map. Dialogs, panels and text fields keep their own keys. */
export function handleGlobalKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return;
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (mod && !event.shiftKey && key === "k") {
    event.preventDefault();
    commandById("palette")?.run();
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
  if (event.key === "Enter") {
    run(event, currentContext() === "list" ? "open" : "reply-all");
    return;
  }
  if (handleSearchChip(event)) return;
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
