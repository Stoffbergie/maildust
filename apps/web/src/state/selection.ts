import type { MessageAction, MessageId, MessageSummary } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { actOnMessages } from "./actions";
import { isMoveAction } from "./pending";
import { prefetchMessage } from "./reader";
import { type ListKey, type ScopeKey, currentScopeAtom, listKeyFor } from "./scopes";
import { endSearch, searchAtom } from "./search";
import { engineStatusAtom } from "./mail";
import { visibleListFamily } from "./lists";

export { currentScopeAtom };

export const currentListKeyAtom = Atom.make((get): ListKey => {
  const search = get(searchAtom);
  const scopeKey = get(currentScopeAtom);
  if (search.active && search.query !== "") {
    return listKeyFor({
      _tag: "search",
      query: search.query,
      scopeKey: search.everywhere ? null : scopeKey,
    });
  }
  return listKeyFor({ _tag: "scope", scopeKey });
});

interface Selection {
  readonly listKey: ListKey | null;
  readonly ids: ReadonlySet<MessageId>;
  readonly anchorId: MessageId | null;
  /** The message the reader shows, as it looked when it was opened. */
  readonly focus: MessageSummary | null;
}

const EMPTY_IDS: ReadonlySet<MessageId> = new Set();

export const selectionAtom = Atom.make<Selection>({
  listKey: null,
  ids: EMPTY_IDS,
  anchorId: null,
  focus: null,
}).pipe(Atom.keepAlive);

export interface ResolvedSelection {
  readonly listKey: ListKey;
  readonly messages: ReadonlyArray<MessageSummary>;
  readonly selectedIds: ReadonlySet<MessageId>;
  readonly focusIndex: number;
  readonly focus: MessageSummary | null;
}

function accountAndKey(message: MessageSummary): string {
  return JSON.stringify([message.accountId, message.key]);
}

/**
 * The selection matched against the list as it is now. A message that moved keeps its key but
 * gets a new id, so a selected row that vanished is found again by its key in the same account.
 */
export const resolvedSelectionAtom = Atom.make((get): ResolvedSelection => {
  const listKey = get(currentListKeyAtom);
  const list = get(visibleListFamily(listKey));
  const selection = get(selectionAtom);
  const messages = list.messages;
  if (selection.listKey !== listKey || selection.ids.size === 0) {
    return { listKey, messages, selectedIds: EMPTY_IDS, focusIndex: -1, focus: selection.focus };
  }
  const indexById = new Map<MessageId, number>();
  const indexByKey = new Map<string, number>();
  messages.forEach((message, index) => {
    indexById.set(message.id, index);
    const messageAccountAndKey = accountAndKey(message);
    if (!indexByKey.has(messageAccountAndKey)) indexByKey.set(messageAccountAndKey, index);
  });
  const selectedIds = new Set<MessageId>();
  for (const id of selection.ids) {
    if (indexById.has(id)) {
      selectedIds.add(id);
      continue;
    }
    if (selection.focus?.id === id) {
      const movedIndex = indexByKey.get(accountAndKey(selection.focus));
      const moved = movedIndex === undefined ? undefined : messages[movedIndex];
      if (moved !== undefined) selectedIds.add(moved.id);
    }
  }
  const focus = selection.focus;
  let focusIndex = -1;
  if (focus !== null) {
    focusIndex = indexById.get(focus.id) ?? indexByKey.get(accountAndKey(focus)) ?? -1;
  }
  return { listKey, messages, selectedIds, focusIndex, focus };
});

function readResolved() {
  return appAtomRegistry.get(resolvedSelectionAtom);
}

function prefetchNeighbours(messages: ReadonlyArray<MessageSummary>, index: number) {
  const next = messages[index + 1];
  const previous = messages[index - 1];
  if (next !== undefined) prefetchMessage(next);
  if (previous !== undefined) prefetchMessage(previous);
}

function isReadOnly(): boolean {
  const status = appAtomRegistry.get(engineStatusAtom);
  return status._tag === "Success" && status.value.mode === "readOnly";
}

/** Shows a message in the reader, marking it read the way Mail does unless nothing may change. */
function open(message: MessageSummary, ids: ReadonlySet<MessageId>, anchorId: MessageId | null) {
  const { listKey, messages } = readResolved();
  appAtomRegistry.set(selectionAtom, { listKey, ids, anchorId, focus: message });
  prefetchMessage(message);
  const index = messages.findIndex((candidate) => candidate.id === message.id);
  if (index !== -1) prefetchNeighbours(messages, index);
  if (!message.isRead && ids.size <= 1 && !isReadOnly()) {
    void actOnMessages({ _tag: "markRead" }, [message]);
  }
}

export function selectOnly(message: MessageSummary) {
  open(message, new Set([message.id]), message.id);
}

export function toggleInSelection(message: MessageSummary) {
  const { selectedIds, focus, listKey } = readResolved();
  const ids = new Set(selectedIds);
  if (ids.has(message.id)) {
    ids.delete(message.id);
    const remaining = [...ids];
    const nextFocusId = remaining.at(-1);
    const nextFocus =
      nextFocusId === undefined
        ? null
        : (readResolved().messages.find((candidate) => candidate.id === nextFocusId) ?? focus);
    appAtomRegistry.set(selectionAtom, {
      listKey,
      ids,
      anchorId: nextFocus?.id ?? null,
      focus: nextFocus,
    });
    return;
  }
  ids.add(message.id);
  open(message, ids, message.id);
}

export function extendSelectionTo(message: MessageSummary) {
  const { messages, listKey } = readResolved();
  const anchorId = appAtomRegistry.get(selectionAtom).anchorId;
  const anchorIndex = messages.findIndex((candidate) => candidate.id === anchorId);
  const targetIndex = messages.findIndex((candidate) => candidate.id === message.id);
  if (anchorIndex === -1 || targetIndex === -1) {
    selectOnly(message);
    return;
  }
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  const ids = new Set(messages.slice(start, end + 1).map((candidate) => candidate.id));
  appAtomRegistry.set(selectionAtom, { listKey, ids, anchorId, focus: message });
  prefetchMessage(message);
}

export function moveFocus(delta: number, extend: boolean) {
  const { messages, focusIndex } = readResolved();
  if (messages.length === 0) return;
  const startIndex = focusIndex === -1 ? (delta > 0 ? -1 : messages.length) : focusIndex;
  const nextIndex = Math.min(messages.length - 1, Math.max(0, startIndex + delta));
  const next = messages[nextIndex];
  if (next === undefined || nextIndex === focusIndex) return;
  if (extend) extendSelectionTo(next);
  else selectOnly(next);
}

export function moveFocusToEdge(edge: "first" | "last") {
  const { messages } = readResolved();
  const target = edge === "first" ? messages[0] : messages.at(-1);
  if (target !== undefined) selectOnly(target);
}

export function selectAll() {
  const { messages, listKey, focus } = readResolved();
  if (messages.length === 0) return;
  appAtomRegistry.set(selectionAtom, {
    listKey,
    ids: new Set(messages.map((message) => message.id)),
    anchorId: messages[0]?.id ?? null,
    focus: focus ?? messages[0] ?? null,
  });
}

export function clearSelection() {
  appAtomRegistry.set(selectionAtom, {
    listKey: null,
    ids: EMPTY_IDS,
    anchorId: null,
    focus: null,
  });
}

export function selectScope(scopeKey: ScopeKey) {
  endSearch();
  clearSelection();
  appAtomRegistry.set(currentScopeAtom, scopeKey);
}

/** The messages an action applies to: the selected rows, or the open message. */
export function selectedMessages(): ReadonlyArray<MessageSummary> {
  const { messages, selectedIds, focus } = readResolved();
  if (selectedIds.size > 0) return messages.filter((message) => selectedIds.has(message.id));
  return focus === null ? [] : [focus];
}

function nextAfterRemoval(
  messages: ReadonlyArray<MessageSummary>,
  removedIds: ReadonlySet<MessageId>,
): MessageSummary | null {
  let lastRemovedIndex = -1;
  messages.forEach((message, index) => {
    if (removedIds.has(message.id)) lastRemovedIndex = index;
  });
  if (lastRemovedIndex === -1) return null;
  for (let index = lastRemovedIndex + 1; index < messages.length; index += 1) {
    const candidate = messages[index];
    if (candidate !== undefined && !removedIds.has(candidate.id)) return candidate;
  }
  for (let index = lastRemovedIndex - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate !== undefined && !removedIds.has(candidate.id)) return candidate;
  }
  return null;
}

/**
 * Acts on the selection. Moving messages away selects the next one first, so the keyboard
 * stays in the list.
 */
export function actOnSelection(
  action: MessageAction,
  explicitTargets?: ReadonlyArray<MessageSummary>,
) {
  const targets = explicitTargets ?? selectedMessages();
  if (targets.length === 0) return;
  if (isMoveAction(action)) {
    const { messages } = readResolved();
    const removedIds = new Set(targets.map((target) => target.id));
    const next = nextAfterRemoval(messages, removedIds);
    if (next === null) clearSelection();
    else selectOnly(next);
  }
  void actOnMessages(action, targets);
}

export function toggleReadOnSelection() {
  const targets = selectedMessages();
  if (targets.length === 0) return;
  const anyUnread = targets.some((target) => !target.isRead);
  actOnSelection(anyUnread ? { _tag: "markRead" } : { _tag: "markUnread" }, targets);
}

export function toggleFlagOnSelection() {
  const targets = selectedMessages();
  if (targets.length === 0) return;
  const anyUnflagged = targets.some((target) => !target.isFlagged);
  actOnSelection(anyUnflagged ? { _tag: "flag" } : { _tag: "unflag" }, targets);
}
