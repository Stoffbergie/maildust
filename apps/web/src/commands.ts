import type { ConversationSummary, MessageDetail, ReplyKind } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { focusSearchField } from "./lib/focus";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { undoLastAction } from "./state/actions";
import { startNewMessage, startReply } from "./state/compose";
import { goToPlace, moveSplit } from "./state/places";
import { detailAtomFor } from "./state/reader";
import { PLACE_NAMES } from "./state/scopes";
import {
  actOnRows,
  clearPicked,
  closeConversation,
  extendPickedTo,
  moveFocus,
  moveFocusToEdge,
  openFocused,
  readingAtom,
  resolvedSelectionAtom,
  selectAll,
  targetRows,
  toggleFlagOnRows,
  togglePicked,
  toggleReadOnRows,
} from "./state/selection";
import { takeTypeAhead } from "./state/typeAhead";
import { openPalette, setShortcutsOpen, toggleNavPanel } from "./state/ui";

export type CommandGroup = "Move around" | "Conversations" | "Write" | "Go to" | "App";

/** What the screen shows, which decides the commands that apply and the hints at the bottom. */
export type CommandContext = "list" | "reading";

export interface AppCommand {
  readonly id: string;
  readonly title: string;
  readonly group: CommandGroup;
  /** Key labels as drawn, one entry per alternative. */
  readonly shortcuts: ReadonlyArray<ReadonlyArray<string>>;
  /** Shown only with a conversation to act on. */
  readonly needsConversation?: boolean;
  /** Where the command applies; omitted means everywhere. */
  readonly contexts?: ReadonlyArray<CommandContext>;
  readonly run: () => void;
}

export const MOD = isMac ? "⌘" : "Ctrl";

function focusedConversation(): ConversationSummary | null {
  const rows = targetRows();
  return rows.length === 1 ? (rows[0] ?? null) : null;
}

async function latestDetail(row: ConversationSummary): Promise<MessageDetail | null> {
  const result = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, detailAtomFor(row.latest)),
  );
  return result._tag === "Success" ? result.value : null;
}

/** Opens a reply of this kind at the bottom of the focused conversation, opening it if needed. */
export function replyToFocused(kind: ReplyKind) {
  const row = focusedConversation();
  if (row === null) {
    takeTypeAhead();
    return;
  }
  if (appAtomRegistry.get(readingAtom) === null) openFocused();
  void latestDetail(row).then((detail) => {
    if (detail === null) {
      takeTypeAhead();
      return;
    }
    startReply(kind, detail, row);
  });
}

function extendSelection(delta: number) {
  const { rows, focusIndex } = appAtomRegistry.get(resolvedSelectionAtom);
  const next = rows[Math.min(rows.length - 1, Math.max(0, focusIndex + delta))];
  if (next !== undefined) extendPickedTo(next);
}

function pickFocused() {
  const { focus } = appAtomRegistry.get(resolvedSelectionAtom);
  if (focus !== null) togglePicked(focus);
}

export const APP_COMMANDS: ReadonlyArray<AppCommand> = [
  {
    id: "next",
    title: "Next conversation",
    group: "Move around",
    shortcuts: [["J"], ["↓"]],
    run: () => moveFocus(1),
  },
  {
    id: "previous",
    title: "Previous conversation",
    group: "Move around",
    shortcuts: [["K"], ["↑"]],
    run: () => moveFocus(-1),
  },
  {
    id: "open",
    title: "Open",
    group: "Move around",
    shortcuts: [["↩"], ["O"]],
    contexts: ["list"],
    needsConversation: true,
    run: openFocused,
  },
  {
    id: "back",
    title: "Back to the list",
    group: "Move around",
    shortcuts: [["Esc"]],
    contexts: ["reading"],
    run: closeConversation,
  },
  {
    id: "first",
    title: "First conversation",
    group: "Move around",
    shortcuts: [[MOD, "↑"]],
    run: () => moveFocusToEdge("first"),
  },
  {
    id: "last",
    title: "Last loaded conversation",
    group: "Move around",
    shortcuts: [[MOD, "↓"]],
    run: () => moveFocusToEdge("last"),
  },
  {
    id: "next-split",
    title: "Next split",
    group: "Move around",
    shortcuts: [["Tab"]],
    contexts: ["list"],
    run: () => moveSplit(1),
  },
  {
    id: "previous-split",
    title: "Previous split",
    group: "Move around",
    shortcuts: [["⇧", "Tab"]],
    contexts: ["list"],
    run: () => moveSplit(-1),
  },
  {
    id: "pick",
    title: "Select conversation",
    group: "Move around",
    shortcuts: [["X"]],
    contexts: ["list"],
    needsConversation: true,
    run: pickFocused,
  },
  {
    id: "extend-down",
    title: "Select the next one too",
    group: "Move around",
    shortcuts: [["⇧", "↓"]],
    contexts: ["list"],
    run: () => extendSelection(1),
  },
  {
    id: "extend-up",
    title: "Select the previous one too",
    group: "Move around",
    shortcuts: [["⇧", "↑"]],
    contexts: ["list"],
    run: () => extendSelection(-1),
  },
  {
    id: "select-all",
    title: "Select all loaded",
    group: "Move around",
    shortcuts: [[MOD, "A"]],
    contexts: ["list"],
    run: selectAll,
  },
  {
    id: "deselect",
    title: "Clear selection",
    group: "Move around",
    shortcuts: [["Esc"]],
    contexts: ["list"],
    run: clearPicked,
  },
  {
    id: "done",
    title: "Mark done",
    group: "Conversations",
    shortcuts: [["E"]],
    needsConversation: true,
    run: () => actOnRows({ _tag: "archive" }),
  },
  {
    id: "trash",
    title: "Move to Trash",
    group: "Conversations",
    shortcuts: [["#"], ["⌫"]],
    needsConversation: true,
    run: () => actOnRows({ _tag: "trash" }),
  },
  {
    id: "toggle-flag",
    title: "Flag or unflag",
    group: "Conversations",
    shortcuts: [["S"]],
    needsConversation: true,
    run: toggleFlagOnRows,
  },
  {
    id: "toggle-read",
    title: "Mark read or unread",
    group: "Conversations",
    shortcuts: [["U"]],
    needsConversation: true,
    run: toggleReadOnRows,
  },
  {
    id: "move",
    title: "Move to mailbox…",
    group: "Conversations",
    shortcuts: [["V"]],
    needsConversation: true,
    run: () => openPalette("move"),
  },
  {
    id: "undo",
    title: "Undo",
    group: "Conversations",
    shortcuts: [["Z"], [MOD, "Z"]],
    run: undoLastAction,
  },
  {
    id: "compose",
    title: "New message",
    group: "Write",
    shortcuts: [["C"], [MOD, "N"]],
    run: startNewMessage,
  },
  {
    id: "reply",
    title: "Reply",
    group: "Write",
    shortcuts: [["R"]],
    needsConversation: true,
    run: () => replyToFocused("reply"),
  },
  {
    id: "reply-all",
    title: "Reply all",
    group: "Write",
    shortcuts: [["A"], ["↩"]],
    needsConversation: true,
    run: () => replyToFocused("replyAll"),
  },
  {
    id: "forward",
    title: "Forward",
    group: "Write",
    shortcuts: [["F"]],
    needsConversation: true,
    run: () => replyToFocused("forward"),
  },
  {
    id: "go-inbox",
    title: `Go to ${PLACE_NAMES.inbox}`,
    group: "Go to",
    shortcuts: [["G", "I"]],
    run: () => goToPlace("inbox"),
  },
  {
    id: "go-flagged",
    title: `Go to ${PLACE_NAMES.flagged}`,
    group: "Go to",
    shortcuts: [["G", "F"]],
    run: () => goToPlace("flagged"),
  },
  {
    id: "go-drafts",
    title: `Go to ${PLACE_NAMES.drafts}`,
    group: "Go to",
    shortcuts: [["G", "D"]],
    run: () => goToPlace("drafts"),
  },
  {
    id: "go-sent",
    title: `Go to ${PLACE_NAMES.sent}`,
    group: "Go to",
    shortcuts: [["G", "S"]],
    run: () => goToPlace("sent"),
  },
  {
    id: "go-junk",
    title: `Go to ${PLACE_NAMES.junk}`,
    group: "Go to",
    shortcuts: [["G", "J"]],
    run: () => goToPlace("junk"),
  },
  {
    id: "places",
    title: "Show places",
    group: "Go to",
    shortcuts: [["M"]],
    run: toggleNavPanel,
  },
  {
    id: "search",
    title: "Search mail",
    group: "App",
    shortcuts: [["/"]],
    run: focusSearchField,
  },
  {
    id: "palette",
    title: "Command palette",
    group: "App",
    shortcuts: [[MOD, "K"]],
    run: () => openPalette("commands"),
  },
  {
    id: "shortcuts",
    title: "Keyboard shortcuts",
    group: "App",
    shortcuts: [["?"]],
    run: () => setShortcutsOpen(true),
  },
];

/** Shortcuts that only exist inside a message being written, listed for reference. */
export const COMPOSE_SHORTCUTS: ReadonlyArray<{
  readonly title: string;
  readonly keys: ReadonlyArray<string>;
}> = [
  { title: "Send", keys: [MOD, "↩"] },
  { title: "Change sender", keys: [MOD, "⇧", "F"] },
  { title: "Close and keep the draft", keys: ["Esc"] },
];

export function commandById(id: string): AppCommand | undefined {
  return APP_COMMANDS.find((command) => command.id === id);
}

export function hasConversationTarget(): boolean {
  return targetRows().length > 0;
}

export function appliesIn(command: AppCommand, context: CommandContext): boolean {
  return command.contexts === undefined || command.contexts.includes(context);
}
