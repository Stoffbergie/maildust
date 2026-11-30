import type {
  ConversationId,
  ConversationSummary,
  MessageAction,
  MessageSummary,
} from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { actOnMessages } from "./actions";
import { visibleListFamily, hasMore, loadMore } from "./lists";
import { engineStatusAtom } from "./mail";
import { isMoveAction } from "./pending";
import { prefetchConversation } from "./reader";
import {
  type ListKey,
  type ScopeKey,
  currentScopeAtom,
  listKeyFor,
  memberSummary,
} from "./scopes";
import { endSearch, isSearching, searchAtom, searchFiltersOf } from "./search";

export { currentScopeAtom };

const LOAD_AHEAD_ROWS = 60;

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

/** The conversation open in the reader, as it looked when it was opened, or null in the list. */
export const readingAtom = Atom.make<ConversationSummary | null>(null).pipe(Atom.keepAlive);

export interface ResolvedSelection {
  readonly listKey: ListKey;
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly picked: ReadonlySet<ConversationId>;
  readonly focusIndex: number;
  readonly focus: ConversationSummary | null;
}

/** The selection matched against the list as it is now. */
export const resolvedSelectionAtom = Atom.make((get): ResolvedSelection => {
  const listKey = get(currentListKeyAtom);
  const rows = get(visibleListFamily(listKey)).rows;
  const selection = get(selectionAtom);
  const focusId = selection.focusByList.get(listKey) ?? null;
  let focusIndex = -1;
  if (focusId !== null) focusIndex = rows.findIndex((row) => row.conversationId === focusId);
  if (focusIndex === -1 && rows.length > 0) focusIndex = 0;
  const picked = selection.pickedList === listKey ? selection.picked : NO_IDS;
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

function prefetchAround(rows: ReadonlyArray<ConversationSummary>, index: number) {
  for (const offset of [0, 1, -1, 2]) {
    const row = rows[index + offset];
    if (row !== undefined) prefetchConversation(row);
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
    prefetchAround(rows, index);
    loadAheadOf(listKey, rows, index);
  }
}

function markOpened(row: ConversationSummary) {
  if (isReadOnly()) return;
  const unread = row.members.filter((member) => !member.isRead);
  if (unread.length === 0) return;
  void actOnMessages(
    { _tag: "markRead" },
    unread.map((member) => memberSummary(row, member)),
  );
}

/** Opens a conversation in place of the list and marks it read, the way Mail does. */
export function openConversation(row: ConversationSummary) {
  focusRow(row);
  appAtomRegistry.set(readingAtom, row);
  markOpened(row);
}

export function openFocused() {
  const { focus, rows } = readResolved();
  const target = focus ?? rows[0];
  if (target !== undefined) openConversation(target);
}

/** Back to the list, on the row that was open. */
export function closeConversation() {
  appAtomRegistry.set(readingAtom, null);
}

export function isReading(): boolean {
  return appAtomRegistry.get(readingAtom) !== null;
}

function pick(listKey: ListKey, picked: ReadonlySet<ConversationId>, anchorId: ConversationId | null) {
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
  const targetIndex = rows.findIndex((candidate) => candidate.conversationId === row.conversationId);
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
 * Moves the keyboard to the next or previous conversation. While reading, the next one opens in
 * place; with `extend`, the rows passed over join the selection.
 */
export function moveFocus(delta: number, extend = false) {
  const { rows, focusIndex } = readResolved();
  if (rows.length === 0) return;
  let startIndex = focusIndex;
  if (focusIndex === -1) startIndex = delta > 0 ? -1 : rows.length;
  const nextIndex = Math.min(rows.length - 1, Math.max(0, startIndex + delta));
  const next = rows[nextIndex];
  if (next === undefined || nextIndex === focusIndex) return;
  if (extend) {
    extendPickedTo(next);
    return;
  }
  if (isReading()) openConversation(next);
  else focusRow(next);
}

export function moveFocusToEdge(edge: "first" | "last") {
  const { rows } = readResolved();
  const target = edge === "first" ? rows[0] : rows.at(-1);
  if (target === undefined) return;
  if (isReading()) openConversation(target);
  else focusRow(target);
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

/** Changes place or split. The new list comes back on the row it was left on. */
export function selectScope(scopeKey: ScopeKey) {
  endSearch();
  closeConversation();
  clearPicked();
  appAtomRegistry.set(currentScopeAtom, scopeKey);
}

/** The rows an action applies to: the picked ones, or the one the keyboard is on. */
export function targetRows(): ReadonlyArray<ConversationSummary> {
  const { rows, picked, focus } = readResolved();
  if (picked.size > 0) return rows.filter((row) => picked.has(row.conversationId));
  const reading = appAtomRegistry.get(readingAtom);
  if (reading !== null) return [focus?.conversationId === reading.conversationId ? focus : reading];
  return focus === null ? [] : [focus];
}

function nextAfterRemoval(
  rows: ReadonlyArray<ConversationSummary>,
  removedIds: ReadonlySet<ConversationId>,
): ConversationSummary | null {
  let lastRemovedIndex = -1;
  rows.forEach((row, index) => {
    if (removedIds.has(row.conversationId)) lastRemovedIndex = index;
  });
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

/** The messages of each row an action works on. */
function messagesFor(
  action: MessageAction,
  rows: ReadonlyArray<ConversationSummary>,
): ReadonlyArray<MessageSummary> {
  return rows.flatMap((row) => {
    const all = row.members.map((member) => memberSummary(row, member));
    switch (action._tag) {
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
  if (action._tag === "archive") return count === 1 ? "Done" : `${conversations}done`;
  if (action._tag === "trash") return `${conversations}moved to Trash`.replace(/^m/, "M");
  return undefined;
}

/**
 * Acts on the picked rows or the focused one. Moving conversations away moves the keyboard on
 * to the next one first, and keeps the reader open on it, so the next step is already there.
 */
export function actOnRows(action: MessageAction, explicitRows?: ReadonlyArray<ConversationSummary>) {
  const rows = explicitRows ?? targetRows();
  const targets = messagesFor(action, rows);
  if (targets.length === 0) return;
  if (isMoveAction(action)) {
    const { rows: listRows, listKey } = readResolved();
    const removedIds = new Set(rows.map((row) => row.conversationId));
    const next = nextAfterRemoval(listRows, removedIds);
    clearPicked();
    if (next === null) {
      setFocus(listKey, null);
      closeConversation();
    } else if (isReading()) {
      openConversation(next);
    } else {
      focusRow(next);
    }
  }
  const label = doneLabel(action, rows.length);
  void actOnMessages(action, targets, label === undefined ? {} : { label });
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
