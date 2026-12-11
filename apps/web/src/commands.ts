import type {
  ConversationSummary,
  MessageDetail,
  MessageKey,
  MessageRef,
  ReplyKind,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { SETTLE_LIMIT_MILLIS } from "./components/reader/frameSettlement";
import { type QuoteSelection, selectedQuote } from "./components/reader/quoteSelection";
import { showToast } from "./lib/toasts";
import { isMac } from "./lib/utils";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { undoLastAction } from "./state/actions";
import { openDraftIdAtom, startNewMessage, startReply } from "./state/compose";
import {
  appleMailState,
  canRestartAppleMail,
  restartAppleMail,
  toggleAppleMail,
} from "./state/engine";
import { visibleMailboxesAtom } from "./state/mail";
import { findMailboxByRole } from "./state/mailData";
import { accountsMissing, missingMailboxSentence } from "./state/missingMailboxes";
import { goToPlace, moveSplit } from "./state/places";
import {
  copyOpenCode,
  openMessageHasAction,
  openMessageHasCode,
  openOpenAction,
} from "./state/quickActions";
import {
  conversationFamily,
  conversationViewKey,
  detailAtomFor,
  newestMessage,
} from "./state/reader";
import { thoughtfulReplyKind } from "./state/replyKind";
import { canCopyMessageLink, copyLinkToOpenMessage } from "./state/messageLinks";
import { openDetailMight } from "./state/openMessage";
import { appUpdateCommandState, checkForAppUpdates } from "./state/appUpdates";
import {
  commandLineState,
  hasDesktopSettings,
  linkCommandLineTool,
  loginState,
  mailLinksState,
  makeDefaultMailApp,
  toggleLaunchAtLogin,
} from "./state/desktopSettings";
import { refreshLocalActivity, refreshLocalConnections } from "./state/localConnections";
import {
  openMessageHasHtml,
  openMessageShownAsSent,
  toggleSwitchedLook,
  togglePlainReading,
} from "./state/messageView";
import { inInboxOnly, sweepOpenSender } from "./state/sweep";
import { askToUnsubscribe, openMessageOffersUnsubscribe } from "./state/unsubscribe";
import { askToDelete } from "./state/blocking";
import {
  inboxFilterAtom,
  peopleOnlyNotificationsState,
  setInboxFilter,
  togglePeopleOnlyNotifications,
} from "./state/inboxFilter";
import { changeInboxStart, freshStartTime } from "./state/inboxStart";
import { canSnoozeTargets, setSnoozeMenuOpen } from "./state/snooze";
import { type ListKey, PLACE_NAMES, currentScopeAtom, messageRefFromKey } from "./state/scopes";
import { startSearch } from "./state/search";
import {
  acknowledgeOpenConversation,
  actOnRows,
  canSettleTargets,
  currentListKeyAtom,
  clearPicked,
  extendPickedTo,
  moveFocus,
  moveFocusToEdge,
  openFocused,
  openConversationAtom,
  resolvedSelectionAtom,
  selectAll,
  targetRows,
  toggleFlagOnRows,
  togglePicked,
  toggleReadOnRows,
} from "./state/selection";
import { holdTypeAhead, releaseTypeAhead, takeTypeAhead } from "./state/typeAhead";
import {
  openPalette,
  paletteAtom,
  setShortcutsOpen,
  shortcutsOpenAtom,
  toggleSidebar,
} from "./state/ui";
import { INTERFACE_FONTS, chooseInterfaceFont, interfaceFontState } from "./state/interfaceFont";
import { currentAppearanceName, currentThemeName } from "./components/themePaletteItems";

export type CommandGroup = "Move around" | "Conversations" | "Write" | "Go to" | "App";

/**
 * Something the app can do. `keys` are the shortcuts that do it, kept for the reference the user
 * opens from the command palette; they are never drawn anywhere else.
 */
export interface AppCommand {
  readonly id: string;
  readonly title: string;
  readonly group: CommandGroup;
  readonly keys: ReadonlyArray<ReadonlyArray<string>>;
  /** Offered only with a conversation to act on. */
  readonly needsConversation?: boolean;
  /** Left out of the palette, for commands that only make sense from the keyboard. */
  readonly keyboardOnly?: boolean;
  /** Offered only while this holds, for actions only some messages allow. */
  readonly available?: () => boolean;
  /** The current state of a setting, shown beside the command in the palette. */
  readonly state?: () => string | null;
  readonly run: () => void;
}

export const MOD = isMac ? "⌘" : "Ctrl";

function singleTarget(): ConversationSummary | null {
  const rows = targetRows();
  return rows.length === 1 ? (rows[0] ?? null) : null;
}

async function messageDetail(message: MessageRef): Promise<MessageDetail | null> {
  const result = await Effect.runPromiseExit(
    AtomRegistry.getResult(appAtomRegistry, detailAtomFor(message)),
  );
  return result._tag === "Success" ? result.value : null;
}

/** The list a conversation is seen from: the one it was opened from, or the list on screen. */
function listKeyFor(row: ConversationSummary): ListKey {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open !== null && open.row.conversationId === row.conversationId) return open.listKey;
  return appAtomRegistry.get(currentListKeyAtom);
}

/** True when the text was selected in one of this conversation's messages. */
function isQuoteIn(row: ConversationSummary, selection: QuoteSelection): boolean {
  const messageId = messageRefFromKey(selection.message).id;
  if (row.members.some((member) => member.id === messageId)) return true;
  const conversation = appAtomRegistry.get(
    conversationFamily(conversationViewKey(row.conversationId, listKeyFor(row))),
  );
  if (conversation._tag !== "Success") return false;
  return conversation.value.messages.some((message) => message.id === messageId);
}

/**
 * The message a conversation shows open as its newest, the one a reply answers by default. It is
 * there at once when the conversation and that message are already loaded.
 */
async function newestDetailOf(row: ConversationSummary): Promise<MessageDetail | null> {
  const conversation = await Effect.runPromiseExit(
    AtomRegistry.getResult(
      appAtomRegistry,
      conversationFamily(conversationViewKey(row.conversationId, listKeyFor(row))),
    ),
  );
  const fromServer = conversation._tag === "Success" ? conversation.value.messages : null;
  return messageDetail(newestMessage(row.latest, fromServer));
}

/**
 * The conversation's inbox messages as the page has them loaded now, or null when it has not
 * loaded the conversation: what a reply begun now may settle.
 */
function loadedInboxKeys(row: ConversationSummary): ReadonlyArray<MessageKey> | null {
  const conversation = appAtomRegistry.get(
    conversationFamily(conversationViewKey(row.conversationId, listKeyFor(row))),
  );
  if (conversation._tag !== "Success") return null;
  return inInboxOnly(conversation.value.messages).map((message) => message.key);
}

/** What the keyboard's commands act on now, as one key: the picked rows, or the open one. */
function commandTargetKey(): string {
  return targetRows()
    .map((row) => row.conversationId)
    .join(",");
}

/**
 * The one reply waiting for the message it answers. It belongs to the command target as it was
 * when it was asked for, and is dropped, with the text typed for it, when that target changes in
 * any way, when a composer, the command palette or the shortcuts open by another route, or when
 * the reader's limit passes.
 */
let pendingReply: { readonly target: string; readonly drop: () => void } | null = null;

/**
 * Opens the composer to answer the chosen conversation. A reply asked for from the keyboard goes
 * to everyone who was on the message; `asAsked` keeps a reply to the sender alone, for the Reply
 * button. Text selected in one of its messages is quoted alone, as a reply to that message.
 */
export function replyToFocused(
  kind: ReplyKind,
  how: "thoughtful" | "asAsked" = "thoughtful",
  options: { readonly instant?: boolean } = {},
) {
  const row = singleTarget();
  if (row === null) {
    takeTypeAhead();
    return;
  }
  const target = commandTargetKey();
  if (pendingReply?.target === target) {
    holdTypeAhead();
    return;
  }
  pendingReply?.drop();
  acknowledgeOpenConversation(row.conversationId);
  const scopeKey = appAtomRegistry.get(currentScopeAtom);
  const selection = kind === "forward" ? null : selectedQuote();
  const quote = selection !== null && isQuoteIn(row, selection) ? selection : null;
  holdTypeAhead();
  const watching: Array<() => void> = [];
  let isPending = true;
  const end = () => {
    isPending = false;
    clearTimeout(giveUp);
    for (const stop of watching) stop();
    pendingReply = null;
  };
  const drop = () => {
    if (!isPending) return;
    end();
    takeTypeAhead();
  };
  const giveUp = setTimeout(drop, SETTLE_LIMIT_MILLIS);
  const dropIfTargetChanged = () => {
    if (commandTargetKey() !== target) drop();
  };
  watching.push(
    appAtomRegistry.subscribe(resolvedSelectionAtom, dropIfTargetChanged),
    appAtomRegistry.subscribe(openConversationAtom, dropIfTargetChanged),
    appAtomRegistry.subscribe(openDraftIdAtom, (draftId) => {
      if (draftId !== null) drop();
    }),
    appAtomRegistry.subscribe(paletteAtom, (palette) => {
      if (palette.open) drop();
    }),
    appAtomRegistry.subscribe(shortcutsOpenAtom, (isOpen) => {
      if (isOpen) drop();
    }),
  );
  pendingReply = { target, drop };
  const answered =
    quote === null ? newestDetailOf(row) : messageDetail(messageRefFromKey(quote.message));
  void answered.then((detail) => {
    if (!isPending) return;
    if (detail === null || detail.summary.conversationId !== row.conversationId) {
      drop();
      return;
    }
    end();
    releaseTypeAhead();
    const replyKind = how === "asAsked" ? kind : thoughtfulReplyKind(kind, detail);
    startReply(replyKind, detail, row, {
      selection: quote === null ? null : quote.text,
      scopeKey,
      inboxAtReply: loadedInboxKeys(row),
      instant: options.instant === true,
    });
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

/** Moves the open conversation, or the picked ones, to their account's Junk mailbox. */
function moveToJunk() {
  const rows = targetRows();
  const allMailboxes = appAtomRegistry.get(visibleMailboxesAtom).value ?? [];
  const accountIds = new Set(rows.map((row) => row.latest.accountId));
  const missing = accountsMissing("junk", accountIds);
  if (missing.length > 0) {
    showToast({
      title: "Couldn't move to Junk",
      description: missingMailboxSentence("junk", missing),
      tone: "error",
    });
  }
  for (const accountId of accountIds) {
    const junk = findMailboxByRole(allMailboxes, accountId, "junk");
    if (junk === undefined) continue;
    actOnRows(
      { _tag: "move", mailboxId: junk.id },
      rows.filter((row) => row.latest.accountId === accountId),
    );
  }
}

export const APP_COMMANDS: ReadonlyArray<AppCommand> = [
  {
    id: "next",
    title: "Next conversation",
    group: "Move around",
    keys: [["J"], ["↓"]],
    run: () => moveFocus(1),
  },
  {
    id: "previous",
    title: "Previous conversation",
    group: "Move around",
    keys: [["K"], ["↑"]],
    run: () => moveFocus(-1),
  },
  {
    id: "open",
    title: "Open the selected conversation",
    group: "Move around",
    keys: [["O"]],
    keyboardOnly: true,
    run: openFocused,
  },
  {
    id: "first",
    title: "First conversation",
    group: "Move around",
    keys: [[MOD, "↑"]],
    run: () => moveFocusToEdge("first"),
  },
  {
    id: "last",
    title: "Last loaded conversation",
    group: "Move around",
    keys: [[MOD, "↓"]],
    run: () => moveFocusToEdge("last"),
  },
  {
    id: "next-split",
    title: "Next account",
    group: "Move around",
    keys: [["Tab"]],
    run: () => moveSplit(1),
  },
  {
    id: "previous-split",
    title: "Previous account",
    group: "Move around",
    keys: [["⇧", "Tab"]],
    run: () => moveSplit(-1),
  },
  {
    id: "pick",
    title: "Select conversation",
    group: "Move around",
    keys: [["X"]],
    needsConversation: true,
    run: pickFocused,
  },
  {
    id: "extend-down",
    title: "Select the next one too",
    group: "Move around",
    keys: [
      ["⇧", "↓"],
      ["⇧", "J"],
    ],
    keyboardOnly: true,
    run: () => extendSelection(1),
  },
  {
    id: "extend-up",
    title: "Select the previous one too",
    group: "Move around",
    keys: [
      ["⇧", "↑"],
      ["⇧", "K"],
    ],
    keyboardOnly: true,
    run: () => extendSelection(-1),
  },
  {
    id: "select-all",
    title: "Select all loaded",
    group: "Move around",
    keys: [[MOD, "A"]],
    run: selectAll,
  },
  {
    id: "deselect",
    title: "Clear selection",
    group: "Move around",
    keys: [["Esc"]],
    keyboardOnly: true,
    run: clearPicked,
  },
  {
    id: "done",
    title: "Settle",
    group: "Conversations",
    keys: [["E"]],
    needsConversation: true,
    available: canSettleTargets,
    run: () => actOnRows({ _tag: "archive" }),
  },
  {
    id: "snooze",
    title: "Snooze…",
    group: "Conversations",
    keys: [["H"]],
    needsConversation: true,
    available: canSnoozeTargets,
    run: () => setSnoozeMenuOpen(true, true),
  },
  {
    id: "trash",
    title: "Delete",
    group: "Conversations",
    keys: [],
    needsConversation: true,
    run: () => void askToDelete(),
  },
  {
    id: "toggle-flag",
    title: "Flag or unflag",
    group: "Conversations",
    keys: [["S"]],
    needsConversation: true,
    run: toggleFlagOnRows,
  },
  {
    id: "toggle-read",
    title: "Mark read or unread",
    group: "Conversations",
    keys: [["U"]],
    needsConversation: true,
    run: toggleReadOnRows,
  },
  {
    id: "move",
    title: "Move to mailbox…",
    group: "Conversations",
    keys: [["V"]],
    needsConversation: true,
    run: () => openPalette("move"),
  },
  {
    id: "junk",
    title: "Move to Junk",
    group: "Conversations",
    keys: [["!"]],
    needsConversation: true,
    run: moveToJunk,
  },
  {
    id: "copy-code",
    title: "Copy the code",
    group: "Conversations",
    keys: [["Y"]],
    needsConversation: true,
    available: openMessageHasCode,
    run: () => void copyOpenCode(),
  },
  {
    id: "open-action",
    title: "Open the message's main link",
    group: "Conversations",
    keys: [["L"]],
    needsConversation: true,
    available: openMessageHasAction,
    run: () => void openOpenAction(),
  },
  {
    id: "unsubscribe",
    title: "Unsubscribe",
    group: "Conversations",
    keys: [["B"]],
    needsConversation: true,
    available: openMessageOffersUnsubscribe,
    run: () => void askToUnsubscribe(),
  },
  {
    id: "sweep-sender",
    title: "Settle everything from this sender",
    group: "Conversations",
    keys: [["W"]],
    needsConversation: true,
    available: () => openDetailMight(() => true),
    run: () => void sweepOpenSender(),
  },
  {
    id: "plain-reading",
    title: "Read as plain text",
    group: "Conversations",
    keys: [["T"]],
    needsConversation: true,
    available: openMessageHasHtml,
    run: togglePlainReading,
  },
  {
    id: "switch-look",
    title: "Show as sent or in my theme",
    group: "Conversations",
    keys: [],
    needsConversation: true,
    available: () => openMessageShownAsSent() !== null,
    state: () => {
      const asSent = openMessageShownAsSent();
      if (asSent === null) return null;
      return asSent ? "As sent" : "My theme";
    },
    run: toggleSwitchedLook,
  },
  {
    id: "copy-link",
    title: "Copy a link to this email",
    group: "Conversations",
    keys: [],
    needsConversation: true,
    available: canCopyMessageLink,
    run: () => void copyLinkToOpenMessage(),
  },
  {
    id: "blocked-senders",
    title: "Blocked senders",
    group: "Conversations",
    keys: [],
    run: () => openPalette("blocked"),
  },
  {
    id: "undo",
    title: "Undo",
    group: "Conversations",
    keys: [["Z"], [MOD, "Z"]],
    run: undoLastAction,
  },
  {
    id: "compose",
    title: "New message",
    group: "Write",
    keys: [["C"], [MOD, "N"]],
    run: () => startNewMessage(true),
  },
  {
    id: "reply",
    title: "Reply",
    group: "Write",
    keys: [["R"]],
    needsConversation: true,
    run: () => replyToFocused("reply", "thoughtful", { instant: true }),
  },
  {
    id: "reply-all",
    title: "Reply all",
    group: "Write",
    keys: [["A"], ["↩"]],
    needsConversation: true,
    run: () => replyToFocused("replyAll", "thoughtful", { instant: true }),
  },
  {
    id: "forward",
    title: "Forward",
    group: "Write",
    keys: [["F"]],
    needsConversation: true,
    run: () => replyToFocused("forward", "thoughtful", { instant: true }),
  },
  {
    id: "snippets",
    title: "Snippets",
    group: "Write",
    keys: [],
    run: () => openPalette("snippets"),
  },
  {
    id: "go-inbox",
    title: PLACE_NAMES.inbox,
    group: "Go to",
    keys: [["G", "I"]],
    run: () => goToPlace("inbox"),
  },
  {
    id: "go-snoozed",
    title: PLACE_NAMES.snoozed,
    group: "Go to",
    keys: [["G", "Z"]],
    run: () => goToPlace("snoozed"),
  },
  {
    id: "go-settled",
    title: PLACE_NAMES.archive,
    group: "Go to",
    keys: [["G", "E"]],
    run: () => goToPlace("archive"),
  },
  {
    id: "go-drafts",
    title: PLACE_NAMES.drafts,
    group: "Go to",
    keys: [["G", "D"]],
    run: () => goToPlace("drafts"),
  },
  {
    id: "go-sent",
    title: PLACE_NAMES.sent,
    group: "Go to",
    keys: [["G", "S"]],
    run: () => goToPlace("sent"),
  },
  {
    id: "go-junk",
    title: PLACE_NAMES.junk,
    group: "Go to",
    keys: [["G", "J"]],
    run: () => goToPlace("junk"),
  },
  {
    id: "search",
    title: "Search mail",
    group: "App",
    keys: [["/"]],
    run: startSearch,
  },
  {
    id: "toggle-sidebar",
    title: "Show or hide the sidebar",
    group: "App",
    keys: [["M"], [MOD, "\\"]],
    run: toggleSidebar,
  },
  {
    id: "default-mail-app",
    title: "Make Maildust the default mail app",
    group: "App",
    keys: [],
    available: hasDesktopSettings,
    state: mailLinksState,
    run: () => void makeDefaultMailApp(),
  },
  {
    id: "launch-at-login",
    title: "Start Maildust at login",
    group: "App",
    keys: [],
    available: hasDesktopSettings,
    state: loginState,
    run: () => void toggleLaunchAtLogin(),
  },
  {
    id: "install-command-line-tool",
    title: "Install command line tool",
    group: "App",
    keys: [],
    available: hasDesktopSettings,
    state: commandLineState,
    run: () => void linkCommandLineTool(),
  },
  {
    id: "check-for-updates",
    title: "Check for updates",
    group: "App",
    keys: [],
    available: hasDesktopSettings,
    state: appUpdateCommandState,
    run: () => void checkForAppUpdates(),
  },
  {
    id: "connect-agent",
    title: "Connect an agent",
    group: "App",
    keys: [],
    run: () => openPalette("connect"),
  },
  {
    id: "agent-connections",
    title: "Agent connections",
    group: "App",
    keys: [],
    run: () => {
      void refreshLocalConnections();
      openPalette("connections");
    },
  },
  {
    id: "agent-activity",
    title: "Agent activity",
    group: "App",
    keys: [],
    run: () => {
      void refreshLocalActivity();
      openPalette("activity");
    },
  },
  {
    id: "inbox-start-from-zero",
    title: "Inbox: start from zero",
    group: "App",
    keys: [],
    run: () => void changeInboxStart(freshStartTime(), "The inbox starts from now"),
  },
  {
    id: "inbox-show-everything",
    title: "Inbox: show everything",
    group: "App",
    keys: [],
    run: () => void changeInboxStart(null, "The inbox shows everything"),
  },
  {
    id: "inbox-filter-people",
    title: "Inbox: people only",
    group: "App",
    keys: [],
    state: () => (appAtomRegistry.get(inboxFilterAtom) === "people" ? "On" : null),
    run: () => {
      goToPlace("inbox");
      setInboxFilter("people");
    },
  },
  {
    id: "inbox-filter-automated",
    title: "Inbox: automated mail",
    group: "App",
    keys: [],
    state: () => (appAtomRegistry.get(inboxFilterAtom) === "automated" ? "On" : null),
    run: () => {
      goToPlace("inbox");
      setInboxFilter("automated");
    },
  },
  {
    id: "inbox-filter-all",
    title: "Inbox: all mail",
    group: "App",
    keys: [],
    state: () => (appAtomRegistry.get(inboxFilterAtom) === "all" ? "On" : null),
    run: () => {
      goToPlace("inbox");
      setInboxFilter("all");
    },
  },
  {
    id: "notifications-people-only",
    title: "Notifications: people only",
    group: "App",
    keys: [],
    state: peopleOnlyNotificationsState,
    run: togglePeopleOnlyNotifications,
  },
  {
    id: "show-apple-mail",
    title: "Show Apple Mail",
    group: "App",
    keys: [],
    state: appleMailState,
    run: toggleAppleMail,
  },
  {
    id: "restart-apple-mail",
    title: "Restart Apple Mail in background",
    group: "App",
    keys: [],
    available: canRestartAppleMail,
    run: restartAppleMail,
  },
  {
    id: "palette",
    title: "Command palette",
    group: "App",
    keys: [[MOD, "K"]],
    keyboardOnly: true,
    run: () => openPalette("commands"),
  },
  {
    id: "shortcuts",
    title: "Keyboard shortcuts",
    group: "App",
    keys: [],
    run: () => setShortcutsOpen(true),
  },
  {
    id: "change-theme",
    title: "Change theme",
    group: "App",
    keys: [[MOD, "⌥", "A"]],
    state: currentThemeName,
    run: () => openPalette("theme"),
  },
  {
    id: "change-appearance",
    title: "Change appearance",
    group: "App",
    keys: [],
    state: currentAppearanceName,
    run: () => openPalette("appearance"),
  },
  ...INTERFACE_FONTS.map((font): AppCommand => ({
    id: `font:${font.id}`,
    title: `Font: ${font.name}`,
    group: "App",
    keys: [],
    state: () => interfaceFontState(font.id),
    run: () => void chooseInterfaceFont(font.id),
  })),
];

/** Shortcuts that only exist inside the composer, for the reference. */
export const COMPOSE_SHORTCUTS: ReadonlyArray<{
  readonly title: string;
  readonly keys: ReadonlyArray<string>;
}> = [
  { title: "Send", keys: [MOD, "↩"] },
  { title: "Send and keep in the inbox", keys: [MOD, "⇧", "↩"] },
  { title: "Send later", keys: [MOD, "⇧", "L"] },
  { title: "Remind if no reply", keys: [MOD, "⇧", "H"] },
  { title: "Insert snippet", keys: [MOD, ";"] },
  { title: "Send anyway, after a concern", keys: [MOD, "↩"] },
  { title: "Attach the latest screenshot", keys: [MOD, "⇧", "S"] },
  { title: "Attach the latest download", keys: [MOD, "⇧", "D"] },
  { title: "Change who it is from", keys: [MOD, "⇧", "F"] },
  { title: "Bold", keys: [MOD, "B"] },
  { title: "Italic", keys: [MOD, "I"] },
  { title: "Underline", keys: [MOD, "U"] },
  { title: "Link", keys: [MOD, "K"] },
  { title: "Close and keep the draft", keys: ["Esc"] },
];

export function commandById(id: string): AppCommand | undefined {
  return APP_COMMANDS.find((command) => command.id === id);
}

export function hasConversationTarget(): boolean {
  return targetRows().length > 0;
}

/** Whether a command can run now: it has what it acts on, and the message allows it. */
export function isCommandAvailable(command: AppCommand): boolean {
  if (command.needsConversation === true && !hasConversationTarget()) return false;
  return command.available?.() ?? true;
}
