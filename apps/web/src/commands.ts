import type { MessageDetail, ReplyKind } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { focusSearchField } from "./lib/focus";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { undoLastAction } from "./state/actions";
import { startNewMessage, startReply } from "./state/compose";
import { visibleMailboxesAtom } from "./state/mail";
import { accounts } from "./state/mailData";
import { detailAtomFor } from "./state/reader";
import {
  FLAGGED_KEY,
  type ScopeKey,
  UNIFIED_INBOX_KEY,
  UNREAD_KEY,
  mailboxScopeKey,
} from "./state/scopes";
import {
  actOnSelection,
  clearSelection,
  currentScopeAtom,
  moveFocus,
  moveFocusToEdge,
  selectAll,
  selectScope,
  selectedMessages,
  selectionAtom,
  toggleFlagOnSelection,
  toggleReadOnSelection,
} from "./state/selection";
import { openPalette, setShortcutsOpen } from "./state/ui";
import { orderedMailboxes } from "./lib/mailboxOrder";

export type CommandGroup = "Messages" | "Compose" | "Navigation" | "App";

export interface AppCommand {
  readonly id: string;
  readonly title: string;
  readonly group: CommandGroup;
  /** Key labels as drawn, one entry per alternative. */
  readonly shortcuts: ReadonlyArray<ReadonlyArray<string>>;
  readonly needsMessage?: boolean;
  readonly run: () => void;
}

export const MOD = isMac ? "⌘" : "Ctrl";

async function focusedDetail(): Promise<MessageDetail | null> {
  const focus = appAtomRegistry.get(selectionAtom).focus;
  if (focus === null) return null;
  const result = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, detailAtomFor(focus)),
  );
  return result._tag === "Success" ? result.value : null;
}

export function replyToFocused(kind: ReplyKind) {
  void focusedDetail().then((detail) => {
    if (detail !== null) startReply(kind, detail);
  });
}

function scopeOrder(): ReadonlyArray<ScopeKey> {
  const allAccounts = appAtomRegistry.get(accounts.atom).value ?? [];
  const allMailboxes = appAtomRegistry.get(visibleMailboxesAtom).value ?? [];
  const keys: Array<ScopeKey> = [UNIFIED_INBOX_KEY, FLAGGED_KEY, UNREAD_KEY];
  for (const account of allAccounts) {
    for (const mailbox of orderedMailboxes(allMailboxes, account.id)) {
      keys.push(mailboxScopeKey(mailbox.id));
    }
  }
  return keys;
}

export function moveScope(delta: number) {
  const keys = scopeOrder();
  const current = appAtomRegistry.get(currentScopeAtom);
  const index = keys.indexOf(current);
  const next = keys[Math.min(keys.length - 1, Math.max(0, index + delta))];
  if (next !== undefined && next !== current) selectScope(next);
}

export const APP_COMMANDS: ReadonlyArray<AppCommand> = [
  {
    id: "next",
    title: "Next message",
    group: "Navigation",
    shortcuts: [["↓"], ["J"]],
    run: () => moveFocus(1, false),
  },
  {
    id: "previous",
    title: "Previous message",
    group: "Navigation",
    shortcuts: [["↑"], ["K"]],
    run: () => moveFocus(-1, false),
  },
  {
    id: "extend",
    title: "Extend selection",
    group: "Navigation",
    shortcuts: [
      ["⇧", "↓"],
      ["⇧", "↑"],
    ],
    run: () => moveFocus(1, true),
  },
  {
    id: "first",
    title: "First message",
    group: "Navigation",
    shortcuts: [[MOD, "↑"]],
    run: () => moveFocusToEdge("first"),
  },
  {
    id: "last",
    title: "Last loaded message",
    group: "Navigation",
    shortcuts: [[MOD, "↓"]],
    run: () => moveFocusToEdge("last"),
  },
  {
    id: "select-all",
    title: "Select all",
    group: "Navigation",
    shortcuts: [[MOD, "A"]],
    run: selectAll,
  },
  {
    id: "deselect",
    title: "Clear selection",
    group: "Navigation",
    shortcuts: [["Esc"]],
    run: clearSelection,
  },
  {
    id: "go-inbox",
    title: "Go to All Inboxes",
    group: "Navigation",
    shortcuts: [[MOD, "1"]],
    run: () => selectScope(UNIFIED_INBOX_KEY),
  },
  {
    id: "go-flagged",
    title: "Go to Flagged",
    group: "Navigation",
    shortcuts: [[MOD, "2"]],
    run: () => selectScope(FLAGGED_KEY),
  },
  {
    id: "go-unread",
    title: "Go to Unread",
    group: "Navigation",
    shortcuts: [[MOD, "3"]],
    run: () => selectScope(UNREAD_KEY),
  },
  {
    id: "next-mailbox",
    title: "Next mailbox",
    group: "Navigation",
    shortcuts: [["⌥", "↓"]],
    run: () => moveScope(1),
  },
  {
    id: "previous-mailbox",
    title: "Previous mailbox",
    group: "Navigation",
    shortcuts: [["⌥", "↑"]],
    run: () => moveScope(-1),
  },
  {
    id: "archive",
    title: "Archive",
    group: "Messages",
    shortcuts: [["E"]],
    needsMessage: true,
    run: () => actOnSelection({ _tag: "archive" }),
  },
  {
    id: "trash",
    title: "Move to Trash",
    group: "Messages",
    shortcuts: [["⌫"], ["#"]],
    needsMessage: true,
    run: () => actOnSelection({ _tag: "trash" }),
  },
  {
    id: "toggle-read",
    title: "Mark as read or unread",
    group: "Messages",
    shortcuts: [["U"], ["⇧", MOD, "U"]],
    needsMessage: true,
    run: toggleReadOnSelection,
  },
  {
    id: "toggle-flag",
    title: "Flag or unflag",
    group: "Messages",
    shortcuts: [["S"], ["⇧", MOD, "L"]],
    needsMessage: true,
    run: toggleFlagOnSelection,
  },
  {
    id: "move",
    title: "Move to mailbox…",
    group: "Messages",
    shortcuts: [["V"]],
    needsMessage: true,
    run: () => openPalette("move"),
  },
  {
    id: "undo",
    title: "Undo last move",
    group: "Messages",
    shortcuts: [[MOD, "Z"]],
    run: undoLastAction,
  },
  {
    id: "new",
    title: "New message",
    group: "Compose",
    shortcuts: [["C"], [MOD, "N"]],
    run: startNewMessage,
  },
  {
    id: "reply",
    title: "Reply",
    group: "Compose",
    shortcuts: [["R"], [MOD, "R"]],
    needsMessage: true,
    run: () => replyToFocused("reply"),
  },
  {
    id: "reply-all",
    title: "Reply all",
    group: "Compose",
    shortcuts: [["A"], ["⇧", MOD, "R"]],
    needsMessage: true,
    run: () => replyToFocused("replyAll"),
  },
  {
    id: "forward",
    title: "Forward",
    group: "Compose",
    shortcuts: [["F"], ["⇧", MOD, "F"]],
    needsMessage: true,
    run: () => replyToFocused("forward"),
  },
  {
    id: "send",
    title: "Send message",
    group: "Compose",
    shortcuts: [[MOD, "↩"]],
    run: () => undefined,
  },
  {
    id: "search",
    title: "Search mail",
    group: "App",
    shortcuts: [["/"], [MOD, "F"]],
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

export function hasMessageTarget(): boolean {
  return selectedMessages().length > 0;
}

export function commandById(id: string): AppCommand | undefined {
  return APP_COMMANDS.find((command) => command.id === id);
}
