import type {
  ConversationId,
  ConversationSummary,
  Mailbox,
  MessageAction,
  MessageId,
  MessageSummary,
} from "@maildust/contracts";
import { isBack, saysItIsBack, stateOf } from "@maildust/shared/threadStatus";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { actOnMessages } from "./actions";
import { filterInboxRows, inboxFilterAtom } from "./inboxFilter";
import { isInboxSource } from "./inboxOrder";
import { visibleListFamily, hasMore, isOutsideList, loadMore, setActiveListKey } from "./lists";
import { engineStatusAtom } from "./mail";
import { mailboxes } from "./mailData";
import { isMoveAction, patchSummary } from "./pending";
import { conversationViewKey, prefetchConversation, setOpenConversationViewKey } from "./reader";
import { clearSnoozeHold, dismissReturned } from "./snoozeCommands";
import {
  type ListKey,
  type ScopeKey,
  currentScopeAtom,
  listKeyFor,
  listSourceFromKey,
  locationOf,
  memberSummary,
} from "./scopes";
import { endSearch, isSearching, searchAtom, searchFiltersOf } from "./search";

export { currentScopeAtom };

const LOAD_AHEAD_ROWS = 60;
const SKIM_OPEN_MILLIS = 90;
const HELD_FALLBACK_MILLIS = 400;
const RAPID_STEP_MILLIS = 110;

export const currentListKeyAtom = Atom.make((get): ListKey => {
  const search = get(searchAtom);
  const scopeKey = get(currentScopeAtom);
  if (isSearching(search)) {
    return listKeyFor({
      _tag: "search",
      query: search.query,
      scopeKey: search.everywhere ? null : scopeKey,
      filters: searchFiltersOf(search),
    });
  }
  return listKeyFor({ _tag: "scope", scopeKey });
});

interface Selection {
  /** The conversation the keyboard is on, per list, so a list comes back where it was left. */
  readonly focusByList: ReadonlyMap<ListKey, ConversationId>;
  /** Conversations picked for one action together, in the list they were picked in. */
  readonly pickedList: ListKey | null;
  readonly picked: ReadonlySet<ConversationId>;
  readonly anchorId: ConversationId | null;
}

const NO_IDS: ReadonlySet<ConversationId> = new Set();

export const selectionAtom = Atom.make<Selection>({
  focusByList: new Map(),
  pickedList: null,
  picked: NO_IDS,
  anchorId: null,
}).pipe(Atom.keepAlive);

/** The conversation open in the message pane, as it looked when opened, and the list it came from. */
export interface OpenConversation {
  readonly row: ConversationSummary;
  readonly listKey: ListKey;
  /**
   * True while the app opened it on its own and the user has not acted on it yet. It stays
   * unread until the user selects it, scrolls it, replies or acts on it.
   */
  readonly awaitingUser: boolean;
  /** The messages that were unread when it opened, so they stay open once read. */
  readonly unreadAtOpen: ReadonlySet<MessageId>;
}

/** Who opened a conversation: the user, deliberately, or the app keeping a message open. */
export type OpenReason = "user" | "app";

/**
 * The open conversation. A message is always open: choosing a place or finishing a search opens
 * the list's first conversation, and moving one away opens the next. It is null only while the
 * list it would come from is empty.
 */
export const openConversationAtom = Atom.make<OpenConversation | null>(null).pipe(Atom.keepAlive);

export interface PendingOpen {
  readonly listKey: ListKey;
  readonly conversationId: ConversationId;
}

/**
 * The row highlighted while rapid or held keyboard navigation skims past intermediate rows.
 * Cleared as soon as the user releases the key, pauses briefly, or triggers another command.
 */
export const pendingOpenAtom = Atom.make<PendingOpen | null>(null).pipe(Atom.keepAlive);

let lastStepAt = 0;
let skimTimer: ReturnType<typeof setTimeout> | undefined;

function cancelDeferredOpen() {
  clearTimeout(skimTimer);
  skimTimer = undefined;
  if (appAtomRegistry.get(pendingOpenAtom) !== null) {
    appAtomRegistry.set(pendingOpenAtom, null);
  }
}

/** Opens the row deferred during rapid keyboard skimming, if one is still waiting in this list. */
export function flushDeferredOpen() {
  const pending = appAtomRegistry.get(pendingOpenAtom);
  if (pending === null) return;
  cancelDeferredOpen();
  const resolved = readResolved();
  if (resolved.listKey !== pending.listKey) return;
  const target =
    resolved.rows.find((row) => row.conversationId === pending.conversationId) ?? resolved.focus;
  if (target !== null) openConversation(target);
}

export interface ResolvedSelection {
  readonly listKey: ListKey;
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly picked: ReadonlySet<ConversationId>;
  readonly focusIndex: number;
  readonly focus: ConversationSummary | null;
}

/** The picked conversations still in the list: one that left it is no longer picked. */
function pickedAmong(
  picked: ReadonlySet<ConversationId>,
  rows: ReadonlyArray<ConversationSummary>,
): ReadonlySet<ConversationId> {
  if (picked.size === 0) return NO_IDS;
  const present = new Set<ConversationId>();
  for (const row of rows) {
    if (picked.has(row.conversationId)) present.add(row.conversationId);
  }
  return present.size === 0 ? NO_IDS : present;
}

/** The selection matched against the list as it is now. */
export const resolvedSelectionAtom = Atom.make((get): ResolvedSelection => {
  const listKey = get(currentListKeyAtom);
  const filter = get(inboxFilterAtom);
  const rawRows = get(visibleListFamily(listKey)).rows;
  const rows = filterInboxRows(rawRows, listSourceFromKey(listKey), filter);
  const selection = get(selectionAtom);
  const focusId = selection.focusByList.get(listKey) ?? null;
  let focusIndex = -1;
  if (focusId !== null) focusIndex = rows.findIndex((row) => row.conversationId === focusId);
  if (focusIndex === -1 && rows.length > 0) focusIndex = 0;
  const picked = selection.pickedList === listKey ? pickedAmong(selection.picked, rows) : NO_IDS;
  return {
    listKey,
    rows,
    picked,
    focusIndex,
    focus: focusIndex === -1 ? null : (rows[focusIndex] ?? null),
  };
});

function readResolved() {
  return appAtomRegistry.get(resolvedSelectionAtom);
}

function isReadOnly(): boolean {
  const status = appAtomRegistry.get(engineStatusAtom);
  return status._tag === "Success" && status.value.mode === "readOnly";
}

function setFocus(listKey: ListKey, conversationId: ConversationId | null) {
  appAtomRegistry.update(selectionAtom, (current) => {
    const focusByList = new Map(current.focusByList);
    if (conversationId === null) focusByList.delete(listKey);
    else focusByList.set(listKey, conversationId);
    return { ...current, focusByList };
  });
}

function prefetchAround(listKey: ListKey, rows: ReadonlyArray<ConversationSummary>, index: number) {
  for (const offset of [0, 1, -1, 2]) {
    const row = rows[index + offset];
    if (row !== undefined) prefetchConversation(row, listKey);
  }
}

function loadAheadOf(listKey: ListKey, rows: ReadonlyArray<ConversationSummary>, index: number) {
  if (rows.length - index < LOAD_AHEAD_ROWS && hasMore(listKey)) void loadMore(listKey);
}

/** Puts the keyboard on a row without opening it. */
export function focusRow(row: ConversationSummary) {
  const { listKey, rows } = readResolved();
  setFocus(listKey, row.conversationId);
  const index = rows.findIndex((candidate) => candidate.conversationId === row.conversationId);
  if (index !== -1) {
    prefetchAround(listKey, rows, index);
    loadAheadOf(listKey, rows, index);
  }
}

/**
 * The returned conversation the user opened or acted on while it is open. It becomes an ordinary
 * row once the user moves on from it, so it does not jump under the cursor.
 */
let seenReturn: ConversationSummary | null = null;

function noteSeen(row: ConversationSummary) {
  if (saysItIsBack(stateOf(row.snooze))) seenReturn = row;
}

function leaveSeenReturn(nextId: ConversationId | null) {
  if (seenReturn === null || seenReturn.conversationId === nextId) return;
  const seen = seenReturn;
  seenReturn = null;
  dismissReturned([seen]);
}

function markOpened(row: ConversationSummary) {
  noteSeen(row);
  if (isReadOnly()) return;
  const unread = row.members.filter((member) => !member.isRead);
  if (unread.length === 0) return;
  void actOnMessages(
    { _tag: "markRead" },
    unread.map((member) => memberSummary(row, member)),
  );
}

function unreadMembers(row: ConversationSummary): ReadonlySet<MessageId> {
  return new Set(row.members.filter((member) => !member.isRead).map((member) => member.id));
}

/**
 * Opens a conversation in the message pane. One the user moved to is marked read, the way Mail
 * does; one the app opened on its own stays unread until the user acts on it.
 */
export function openConversation(row: ConversationSummary, reason: OpenReason = "user") {
  cancelDeferredOpen();
  focusRow(row);
  const { listKey } = readResolved();
  const previous = appAtomRegistry.get(openConversationAtom);
  const sameAsOpen = previous !== null && previous.row.conversationId === row.conversationId;
  const unreadAtOpen = sameAsOpen ? previous.unreadAtOpen : unreadMembers(row);
  const awaitingUser = reason === "app" && (!sameAsOpen || previous.awaitingUser);
  leaveSeenReturn(row.conversationId);
  appAtomRegistry.set(openConversationAtom, { row, listKey, awaitingUser, unreadAtOpen });
  if (!awaitingUser) markOpened(row);
}

/**
 * The user acted on a conversation the app opened for them: scrolled it, replied or chose it.
 * It is marked read now. An act in any other conversation, such as the one still on screen while
 * the next is prepared, acknowledges nothing.
 */
export function acknowledgeOpenConversation(conversationId: ConversationId) {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null || !open.awaitingUser || open.row.conversationId !== conversationId) return;
  appAtomRegistry.set(openConversationAtom, { ...open, awaitingUser: false });
  const { rows } = readResolved();
  const current = rows.find((row) => row.conversationId === open.row.conversationId);
  markOpened(current ?? open.row);
}

function settleAwaitingFor(rows: ReadonlyArray<ConversationSummary>) {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null || !open.awaitingUser) return;
  if (!rows.some((row) => row.conversationId === open.row.conversationId)) return;
  appAtomRegistry.set(openConversationAtom, { ...open, awaitingUser: false });
}

/** Opens the row the keyboard is on, when it is not already the open one. */
export function openFocused() {
  const { focus, rows } = readResolved();
  const target = focus ?? rows[0];
  if (target !== undefined) openConversation(target);
}

export function openRowId(): ConversationId | null {
  return appAtomRegistry.get(openConversationAtom)?.row.conversationId ?? null;
}

function closeConversation() {
  cancelDeferredOpen();
  leaveSeenReturn(null);
  appAtomRegistry.set(openConversationAtom, null);
}

function pick(
  listKey: ListKey,
  picked: ReadonlySet<ConversationId>,
  anchorId: ConversationId | null,
) {
  appAtomRegistry.update(selectionAtom, (current) => ({
    ...current,
    pickedList: picked.size === 0 ? null : listKey,
    picked,
    anchorId,
  }));
}

/** Adds the focused row to the selection, or takes it out. */
export function togglePicked(row: ConversationSummary) {
  const { listKey, picked } = readResolved();
  const next = new Set(picked);
  if (next.has(row.conversationId)) next.delete(row.conversationId);
  else next.add(row.conversationId);
  focusRow(row);
  pick(listKey, next, row.conversationId);
}

export function extendPickedTo(row: ConversationSummary) {
  const { listKey, rows, focus } = readResolved();
  const anchorId = appAtomRegistry.get(selectionAtom).anchorId ?? focus?.conversationId ?? null;
  const anchorIndex = rows.findIndex((candidate) => candidate.conversationId === anchorId);
  const targetIndex = rows.findIndex(
    (candidate) => candidate.conversationId === row.conversationId,
  );
  if (anchorIndex === -1 || targetIndex === -1) {
    togglePicked(row);
    return;
  }
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  const picked = new Set(rows.slice(start, end + 1).map((candidate) => candidate.conversationId));
  focusRow(row);
  pick(listKey, picked, anchorId);
}

/**
 * Opens the next or previous conversation. With `extend`, the keyboard moves without opening and
 * the rows passed over join the selection. Held or rapid steps move focus immediately and defer
 * opening until the key is released or movement pauses, keeping scrolling smooth.
 */
export function moveFocus(
  delta: number,
  extend = false,
  options: { readonly repeat?: boolean } = {},
) {
  const { listKey, rows, focusIndex } = readResolved();
  if (rows.length === 0) return;
  let startIndex = focusIndex;
  if (focusIndex === -1) startIndex = delta > 0 ? -1 : rows.length;
  const nextIndex = Math.min(rows.length - 1, Math.max(0, startIndex + delta));
  const next = rows[nextIndex];
  if (next === undefined || nextIndex === focusIndex) return;
  if (extend) {
    cancelDeferredOpen();
    extendPickedTo(next);
    return;
  }
  const now = performance.now();
  const isHeld = options.repeat === true;
  const isRapid = isHeld || now - lastStepAt < RAPID_STEP_MILLIS;
  lastStepAt = now;
  if (!isRapid) {
    openConversation(next);
    return;
  }
  setFocus(listKey, next.conversationId);
  loadAheadOf(listKey, rows, nextIndex);
  appAtomRegistry.set(pendingOpenAtom, { listKey, conversationId: next.conversationId });
  clearTimeout(skimTimer);
  skimTimer = setTimeout(flushDeferredOpen, isHeld ? HELD_FALLBACK_MILLIS : SKIM_OPEN_MILLIS);
}

export function moveFocusToEdge(edge: "first" | "last") {
  const { rows } = readResolved();
  const target = edge === "first" ? rows[0] : rows.at(-1);
  if (target === undefined) return;
  openConversation(target);
}

export function selectAll() {
  const { rows, listKey } = readResolved();
  if (rows.length === 0) return;
  pick(listKey, new Set(rows.map((row) => row.conversationId)), rows[0]?.conversationId ?? null);
}

export function clearPicked() {
  pick(readResolved().listKey, NO_IDS, null);
}

export function hasPicked(): boolean {
  return readResolved().picked.size > 0;
}

/**
 * Changes place or account. The new list opens on the row it was left on, or its first, as soon
 * as it has rows.
 */
export function selectScope(scopeKey: ScopeKey) {
  cancelDeferredOpen();
  endSearch();
  clearPicked();
  appAtomRegistry.set(currentScopeAtom, scopeKey);
}

/**
 * Ends a search. A result that is open stays open when the list being returned to has it too;
 * otherwise that list's own conversation opens again.
 */
export function leaveSearch() {
  cancelDeferredOpen();
  const open = appAtomRegistry.get(openConversationAtom);
  endSearch();
  if (open === null) return;
  const { rows, listKey } = readResolved();
  const stillThere = rows.find((row) => row.conversationId === open.row.conversationId);
  if (stillThere === undefined) return;
  setFocus(listKey, stillThere.conversationId);
  appAtomRegistry.set(openConversationAtom, { ...open, listKey });
}

/** Finishes a search by opening its first result. */
export function finishSearch() {
  const { rows } = readResolved();
  const first = rows[0];
  if (first !== undefined) openConversation(first, "app");
}

/**
 * Keeps a conversation open: whenever the list on screen is not a search and the open
 * conversation came from another list, the list's own conversation opens as soon as it has one.
 * A list that empties, here or because its mail was settled elsewhere, leaves the pane empty.
 */
export function startKeepingConversationOpen(): () => void {
  const run = () => {
    if (isSearching(appAtomRegistry.get(searchAtom))) return;
    const resolved = readResolved();
    const open = appAtomRegistry.get(openConversationAtom);
    const list = appAtomRegistry.get(visibleListFamily(resolved.listKey));
    const listIsEmpty = list.status === "ready" && resolved.rows.length === 0;
    if (listIsEmpty) {
      if (open !== null) closeConversation();
      return;
    }
    if (open !== null && open.listKey === resolved.listKey) return;
    if (resolved.focus !== null) openConversation(resolved.focus, "app");
  };
  const check = () => queueMicrotask(run);
  const stopSelection = appAtomRegistry.subscribe(resolvedSelectionAtom, check);
  const stopActiveList = appAtomRegistry.subscribe(currentListKeyAtom, setActiveListKey, {
    immediate: true,
  });
  const stopOpenView = appAtomRegistry.subscribe(
    openConversationAtom,
    (open) => {
      setOpenConversationViewKey(
        open === null ? null : conversationViewKey(open.row.conversationId, open.listKey),
      );
    },
    { immediate: true },
  );
  run();
  return () => {
    stopSelection();
    stopActiveList();
    stopOpenView();
    setOpenConversationViewKey(null);
  };
}

/** The rows an action applies to: the picked ones, or the one the keyboard is on. */
export function targetRows(): ReadonlyArray<ConversationSummary> {
  return targetRowsOf(readResolved(), appAtomRegistry.get(openConversationAtom));
}

/**
 * The list the rows an action applies to were taken from: the one on screen, or the open
 * conversation's own list while the one on screen does not hold it.
 */
export function targetListKeyOf(
  resolved: ResolvedSelection,
  open: OpenConversation | null,
  onScreen: ListKey,
): ListKey {
  if (resolved.picked.size > 0 || open === null) return onScreen;
  const listed = resolved.rows.some((row) => row.conversationId === open.row.conversationId);
  return listed ? onScreen : open.listKey;
}

export function targetListKey(): ListKey {
  return targetListKeyOf(
    readResolved(),
    appAtomRegistry.get(openConversationAtom),
    appAtomRegistry.get(currentListKeyAtom),
  );
}

/** The rows an action applies to, worked out from a selection and an open conversation. */
export function targetRowsOf(
  resolved: ResolvedSelection,
  open: OpenConversation | null,
): ReadonlyArray<ConversationSummary> {
  const { rows, picked, focus } = resolved;
  if (picked.size > 0) return rows.filter((row) => picked.has(row.conversationId));
  if (open !== null) {
    const current = rows.find((row) => row.conversationId === open.row.conversationId);
    return [current ?? open.row];
  }
  return focus === null ? [] : [focus];
}

function nextAfterRemoval(
  rows: ReadonlyArray<ConversationSummary>,
  removedIds: ReadonlySet<ConversationId>,
  startAfter: ConversationId | null,
): ConversationSummary | null {
  let lastRemovedIndex = -1;
  rows.forEach((row, index) => {
    if (removedIds.has(row.conversationId)) lastRemovedIndex = index;
  });
  if (startAfter !== null) {
    const startIndex = rows.findIndex((row) => row.conversationId === startAfter);
    if (startIndex !== -1) lastRemovedIndex = startIndex;
  }
  if (lastRemovedIndex === -1) return null;
  for (let index = lastRemovedIndex + 1; index < rows.length; index += 1) {
    const candidate = rows[index];
    if (candidate !== undefined && !removedIds.has(candidate.conversationId)) return candidate;
  }
  for (let index = lastRemovedIndex - 1; index >= 0; index -= 1) {
    const candidate = rows[index];
    if (candidate !== undefined && !removedIds.has(candidate.conversationId)) return candidate;
  }
  return null;
}

/**
 * Moves the keyboard and the reader on to the conversation after these, as they leave the list,
 * so the next step is already there. `startAfter` names the row to look on from, for rows that
 * leave from all over the list; otherwise it is the last of them.
 */
export function stepPastRows(
  removedIds: ReadonlySet<ConversationId>,
  openNextAs: OpenReason = "user",
  startAfter: ConversationId | null = null,
) {
  const { rows: listRows, listKey, picked } = readResolved();
  const open = appAtomRegistry.get(openConversationAtom);
  const openLeaves = open === null || removedIds.has(open.row.conversationId);
  const pickedLeave = [...removedIds].some((id) => picked.has(id));
  if (openNextAs === "user" && pickedLeave) clearPicked();
  if (!openLeaves) return;
  const next = nextAfterRemoval(listRows, removedIds, startAfter);
  if (next === null) {
    setFocus(listKey, null);
    closeConversation();
  } else {
    openConversation(next, openNextAs);
  }
}

/** Whether a message is stored in a Sent mailbox. */
function isInSent(message: MessageSummary): boolean {
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  return all.some((mailbox) => mailbox.id === message.mailboxId && mailbox.role === "sent");
}

/**
 * The messages of each row an action works on. Settling from an inbox leaves the sent messages a
 * flagged row shows where they are.
 */
function messagesFor(
  action: MessageAction,
  rows: ReadonlyArray<ConversationSummary>,
  fromInbox = false,
): ReadonlyArray<MessageSummary> {
  return rows.flatMap((row) => {
    const all = row.members.map((member) => memberSummary(row, member));
    switch (action._tag) {
      case "archive":
        return fromInbox ? all.filter((message) => !isInSent(message)) : all;
      case "markRead":
        return all.filter((message) => !message.isRead);
      case "markUnread":
        return all.slice(0, 1);
      case "flag":
        return all.slice(0, 1);
      case "unflag":
        return all.filter((message) => message.isFlagged);
      default:
        return all;
    }
  });
}

function doneLabel(action: MessageAction, count: number): string | undefined {
  const conversations = count === 1 ? "" : `${count.toLocaleString()} conversations `;
  if (action._tag === "archive") return count === 1 ? "Settled" : `${conversations}settled`;
  if (action._tag === "trash") return `${conversations}moved to Trash`.replace(/^m/, "M");
  return undefined;
}

/**
 * Lays an action over the open conversation's snapshot, which the reader falls back to once its
 * row is no longer loaded, so the reader keeps showing the conversation as it now is. Hands back
 * the step that puts the snapshot back, for when Mail does not carry the action out.
 */
function patchOpenRow(
  action: MessageAction,
  rows: ReadonlyArray<ConversationSummary>,
): (() => void) | null {
  const open = appAtomRegistry.get(openConversationAtom);
  const row = rows.find((candidate) => candidate.conversationId === open?.row.conversationId);
  if (open === null || row === undefined) return null;
  const targetIds = new Set(messagesFor(action, [row]).map((message) => message.id));
  const members = row.members.map((member) =>
    targetIds.has(member.id) ? patchSummary(member, action) : member,
  );
  const latest = targetIds.has(row.latest.id) ? patchSummary(row.latest, action) : row.latest;
  const isFlagged = members.some((member) => member.isFlagged);
  const patched = { ...row, latest, members, isFlagged };
  appAtomRegistry.set(openConversationAtom, { ...open, row: patched });
  return () => {
    const current = appAtomRegistry.get(openConversationAtom);
    if (current?.row === patched) appAtomRegistry.set(openConversationAtom, { ...current, row });
  };
}

function isReturnedNoReply(row: ConversationSummary): boolean {
  return (
    row.snooze !== undefined && isBack(row.snooze._tag) && row.snooze.reason._tag === "noReply"
  );
}

/** Whether settling any of `rows` from `listKey` would move mail out of its current home. */
export function canSettleRows(
  rows: ReadonlyArray<ConversationSummary>,
  listKey: ListKey,
  allMailboxes: ReadonlyArray<Mailbox>,
): boolean {
  if (rows.length === 0) return false;
  const source = listSourceFromKey(listKey);
  if (isInboxSource(source) && rows.some(isReturnedNoReply)) {
    return true;
  }
  const targets = messagesFor({ _tag: "archive" }, rows, isInboxSource(source));
  if (targets.length === 0) return false;
  const archiveIds = new Set(
    allMailboxes.filter((mailbox) => mailbox.role === "archive").map((mailbox) => mailbox.id),
  );
  if (source._tag === "scope") {
    const location = locationOf(source.scopeKey);
    if (location._tag === "place" && location.place === "archive") return false;
    if (location._tag === "mailbox") return !archiveIds.has(location.mailboxId);
  }
  if (allMailboxes.length === 0) return true;
  const inboxIds = new Set(
    allMailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  return targets.some(
    (message) =>
      message.labels.some((label) => inboxIds.has(label)) || !archiveIds.has(message.mailboxId),
  );
}

export function canSettleTargets(): boolean {
  return canSettleRows(
    targetRows(),
    targetListKey(),
    appAtomRegistry.get(mailboxes.atom).value ?? [],
  );
}

/**
 * Acts on the picked rows or the focused one. Moving conversations away moves the keyboard on
 * to the next one first, and keeps the reader open on it, so the next step is already there.
 */
export function actOnRows(
  action: MessageAction,
  explicitRows?: ReadonlyArray<ConversationSummary>,
  options: {
    /** The place or mailbox the rows were seen in, when it is not the one on screen. */
    readonly scopeKey?: ScopeKey;
    /** Who opens the next conversation: the user who moved these away, or the app on its own. */
    readonly openNextAs?: OpenReason;
  } = {},
) {
  const rows = explicitRows ?? targetRows();
  let listKey: ListKey;
  if (options.scopeKey !== undefined) {
    listKey = listKeyFor({ _tag: "scope", scopeKey: options.scopeKey });
  } else if (explicitRows !== undefined) {
    listKey = readResolved().listKey;
  } else {
    listKey = targetListKey();
  }
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? [];
  if (action._tag === "archive" && !canSettleRows(rows, listKey, allMailboxes)) {
    return;
  }
  const fromInbox = isInboxSource(listSourceFromKey(listKey));
  const noReplyRows = action._tag === "archive" && fromInbox ? rows.filter(isReturnedNoReply) : [];
  const noReplyIds = new Set(noReplyRows.map((row) => row.conversationId));
  const targets = messagesFor(action, rows, fromInbox);
  if (targets.length === 0 && noReplyRows.length === 0) return;
  settleAwaitingFor(rows);
  if (seenReturn !== null && noReplyIds.has(seenReturn.conversationId)) seenReturn = null;
  const openId = openRowId();
  for (const row of rows) {
    if (row.conversationId === openId && !noReplyIds.has(row.conversationId)) noteSeen(row);
  }
  dismissReturned(
    rows.filter((row) => row.conversationId !== openId && !noReplyIds.has(row.conversationId)),
  );
  let restoreOpenRow: (() => void) | null = null;
  if (isMoveAction(action)) {
    stepPastRows(new Set(rows.map((row) => row.conversationId)), options.openNextAs);
  } else if (action._tag === "flag" || action._tag === "unflag") {
    restoreOpenRow = patchOpenRow(action, rows);
    const source = listSourceFromKey(readResolved().listKey);
    const flagged = action._tag === "flag";
    const leaving = rows.filter((row) => isOutsideList(row, flagged, source));
    if (leaving.length > 0) {
      stepPastRows(new Set(leaving.map((row) => row.conversationId)), options.openNextAs);
    }
  }
  if (noReplyRows.length > 0) {
    void clearSnoozeHold(noReplyRows).then((problem) => {
      if (problem !== null) {
        showToast({ title: "Couldn't settle reminder", description: problem, tone: "error" });
      } else if (targets.length === 0) {
        showToast({ title: doneLabel(action, noReplyRows.length) ?? "Settled" });
      }
    });
  }
  if (targets.length === 0) return;
  const label = doneLabel(action, rows.length);
  void actOnMessages(action, targets, {
    rows,
    ...(label === undefined ? {} : { label }),
    ...(options.scopeKey === undefined ? {} : { scopeKey: options.scopeKey }),
  }).then((collected) => {
    if (restoreOpenRow !== null && collected.applied < targets.length) restoreOpenRow();
  });
}

export function toggleReadOnRows() {
  const rows = targetRows();
  if (rows.length === 0) return;
  const anyUnread = rows.some((row) => row.unreadCount > 0);
  actOnRows(anyUnread ? { _tag: "markRead" } : { _tag: "markUnread" }, rows);
}

export function toggleFlagOnRows() {
  const rows = targetRows();
  if (rows.length === 0) return;
  const anyUnflagged = rows.some((row) => !row.isFlagged);
  actOnRows(anyUnflagged ? { _tag: "flag" } : { _tag: "unflag" }, rows);
}
