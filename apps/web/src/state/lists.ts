import {
  InvalidCursorError,
  MAIL_METHODS,
  MAX_PAGE_SIZE,
  type ConversationMember,
  type ConversationPage,
  type ConversationSummary,
  type MailChange,
  type MailboxRole,
  type MessageCursor,
  type MessageSummary,
} from "@maildust/contracts";
import { inboxSortTime, isBack, stateOf } from "@maildust/shared/threadStatus";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { rememberAddresses } from "./contacts";
import { failureOf } from "./loadable";
import { inboxStart, mailboxes } from "./mailData";
import { isInboxSource, isPinned, orderInbox } from "./inboxOrder";
import { applyPendingToRows, isBeingSettled, pendingActionsAtom } from "./pending";
import { applySnoozeOverrides, snoozeOverridesAtom } from "./snoozeOverrides";
import {
  type ListKey,
  type ListSource,
  type ScopeKey,
  listSourceFromKey,
  locationOf,
  refOf,
  scopeFromKey,
} from "./scopes";

const HEAD_PAGE_SIZE = 100;
const MORE_PAGE_SIZE = 200;
const SCOPE_IDLE_TTL = "10 minutes";
const SEARCH_IDLE_TTL = "1 minute";
const HIDDEN_FROM_FLAGGED_AND_UNREAD = new Set<MailboxRole>(["trash", "junk", "sent", "drafts"]);

export interface ListState {
  readonly status: "loading" | "ready" | "failed";
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly nextCursor: MessageCursor | null;
  readonly loadingMore: boolean;
  readonly error: unknown;
  /** When the request behind the newest rows started. */
  readonly requestedAt: number;
}

const INITIAL_STATE: ListState = {
  status: "loading",
  rows: [],
  nextCursor: null,
  loadingMore: false,
  error: null,
  requestedAt: 0,
};

const isInvalidCursor = Schema.is(InvalidCursorError);

interface ListController {
  headRunning: boolean;
  headAgain: boolean;
  generation: number;
  /** The next first page replaces the loaded rows instead of being laid over them. */
  replaceNext: boolean;
  /** More rows were asked for while the loaded rows were being re-read. */
  moreWanted: boolean;
  /** The last re-read of the loaded rows failed, so they may miss a change. */
  missesChange: boolean;
}

const controllers = new Map<ListKey, ListController>();

function fetchPage(source: ListSource, cursor: MessageCursor | undefined, limit: number) {
  return MailClient.MailClient.use((client) => {
    const cursorInput = cursor === undefined ? {} : { cursor };
    if (source._tag === "search") {
      const scopeInput = source.scopeKey === null ? {} : { scope: scopeFromKey(source.scopeKey) };
      return client[MAIL_METHODS.conversationsSearch]({
        query: source.query,
        filters: source.filters,
        limit,
        ...scopeInput,
        ...cursorInput,
      });
    }
    return client[MAIL_METHODS.conversationsList]({
      scope: scopeFromKey(source.scopeKey),
      limit,
      ...cursorInput,
    });
  });
}

function rememberParticipants(page: ConversationPage) {
  rememberAddresses(page.conversations.flatMap((row) => row.participants));
}

export const listStateFamily = Atom.family((listKey: ListKey) => {
  const source = listSourceFromKey(listKey);
  return Atom.writable(
    (get) => {
      controllers.set(listKey, {
        headRunning: false,
        headAgain: false,
        generation: 0,
        replaceNext: false,
        moreWanted: false,
        missesChange: false,
      });
      get.addFinalizer(() => controllers.delete(listKey));
      queueMicrotask(() => void refreshList(listKey));
      return INITIAL_STATE;
    },
    (context, value: ListState) => context.setSelf(value),
  ).pipe(Atom.setIdleTTL(source._tag === "search" ? SEARCH_IDLE_TTL : SCOPE_IDLE_TTL));
});

/**
 * The list as it should look now: loaded rows with actions and snoozes still on their way already
 * applied, and an inbox in its triage order, so flagging moves a row to the top at once.
 */
export const visibleListFamily = Atom.family((listKey: ListKey) =>
  Atom.make((get) => {
    const state = get(listStateFamily(listKey));
    const source = listSourceFromKey(listKey);
    const pending = get(pendingActionsAtom);
    const afterActions = applyPendingToRows(state.rows, pending, source, state.requestedAt);
    const afterSnoozes = applySnoozeOverrides(
      afterActions,
      get(snoozeOverridesAtom),
      source,
      state.requestedAt,
    );
    const placed = afterSnoozes.some((row) => isOutsideList(row, row.isFlagged, source))
      ? afterSnoozes.filter((row) => !isOutsideList(row, row.isFlagged, source))
      : afterSnoozes;
    const rows = isInboxSource(source) ? orderInbox(placed) : placed;
    if (rows === state.rows) return state;
    return { ...state, rows };
  }),
);

function isSettledSource(source: ListSource): boolean {
  if (source._tag !== "scope") return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "archive";
}

/**
 * Whether a change re-reads every row the list has loaded instead of only its first page. Settled
 * orders rows by when they were settled, so a change can move or add a row anywhere in what is
 * loaded, where a first page never reaches.
 */
function rereadsLoadedRange(source: ListSource): boolean {
  return isSettledSource(source);
}

/** Reads from the top until it has at least `count` rows or reaches the end. */
const fetchRange = Effect.fn("lists.fetchRange")(function* (source: ListSource, count: number) {
  const conversations: Array<ConversationSummary> = [];
  const seen = new Set<string>();
  let cursor: MessageCursor | undefined = undefined;
  do {
    const page: ConversationPage = yield* fetchPage(source, cursor, MAX_PAGE_SIZE);
    for (const row of page.conversations) {
      if (seen.has(row.conversationId)) continue;
      seen.add(row.conversationId);
      conversations.push(row);
    }
    if (page.nextCursor === null) return { conversations, nextCursor: null };
    cursor = page.nextCursor;
  } while (conversations.length < count);
  return { conversations, nextCursor: cursor };
});

/** Whether a conversation is settled: it has no inbox mail, or only mail from before the inbox starts. */
function isSettledRow(row: ConversationSummary): boolean {
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? null;
  if (allMailboxes === null) return false;
  const inboxIds = new Set(
    allMailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  const inInbox = row.members.some(
    (member) =>
      inboxIds.has(member.mailboxId) || member.labels.some((label) => inboxIds.has(label)),
  );
  if (!inInbox) return true;
  const startsAt = appAtomRegistry.get(inboxStart.atom).value?.startsAt ?? null;
  return startsAt !== null && Date.parse(row.latest.receivedAt) < Date.parse(startsAt);
}

/**
 * Whether a list leaves a conversation out once its flag is `flagged`. A flag pins a conversation
 * to the inbox: the inbox shows a settled one only while it is flagged or back from a snooze, and
 * Settled, once the inbox has a start, shows no flagged one.
 */
export function isOutsideList(
  row: ConversationSummary,
  flagged: boolean,
  source: ListSource,
): boolean {
  if (isInboxSource(source)) return !flagged && !isBack(stateOf(row.snooze)) && isSettledRow(row);
  if (!isSettledSource(source)) return false;
  const startsAt = appAtomRegistry.get(inboxStart.atom).value?.startsAt ?? null;
  return flagged && startsAt !== null;
}

function readState(listKey: ListKey): ListState {
  return appAtomRegistry.get(listStateFamily(listKey));
}

function writeState(listKey: ListKey, next: ListState) {
  if (!controllers.has(listKey)) return;
  appAtomRegistry.set(listStateFamily(listKey), next);
}

/** When a row sorts among loaded rows: when it was settled in Maildust, else its newest message. */
function rowTime(row: ConversationSummary): number {
  return Date.parse(row.settledAt ?? row.latest.receivedAt);
}

function isNewer(left: ConversationSummary, right: ConversationSummary): boolean {
  if (rowTime(left) !== rowTime(right)) return rowTime(left) > rowTime(right);
  const leftSettled = left.settledAt !== undefined;
  if (leftSettled !== (right.settledAt !== undefined)) return leftSettled;
  return Number(left.latest.id) > Number(right.latest.id);
}

function pageSortTime(row: ConversationSummary): number {
  if (row.settledAt !== undefined) return Date.parse(row.settledAt);
  return inboxSortTime(row);
}

/**
 * The page's oldest row in the store's own order. An inbox's first page also carries its flagged
 * and returned conversations, which can be older than the rest and say nothing about where the
 * page ends.
 */
function oldestPaged(page: ConversationPage, isInbox: boolean): ConversationSummary | undefined {
  const paged = isInbox
    ? page.conversations.filter((row) => !isLeadingRow(row))
    : page.conversations;
  const sortTime = isInbox ? pageSortTime : rowTime;
  return paged.reduce<ConversationSummary | undefined>((oldest, row) => {
    if (oldest === undefined) return row;
    return sortTime(row) < sortTime(oldest) ? row : oldest;
  }, undefined);
}

/** Whether a row leads the inbox only because it is flagged or back from a snooze. */
function isLeadingRow(row: ConversationSummary): boolean {
  return isPinned(row) || isBack(stateOf(row.snooze));
}

/** The row as an ordinary one: neither flagged nor marked as back from a snooze. */
function asOrdinary(row: ConversationSummary): ConversationSummary {
  const { snooze: _mark, ...unmarked } = row;
  return {
    ...unmarked,
    isFlagged: false,
    latest: row.latest.isFlagged ? { ...row.latest, isFlagged: false } : row.latest,
    members: row.members.map((member) =>
      member.isFlagged ? { ...member, isFlagged: false } : member,
    ),
  };
}

function withoutSnooze(row: ConversationSummary): ConversationSummary {
  if (row.snooze === undefined) return row;
  const { snooze: _mark, ...unmarked } = row;
  return unmarked;
}

/**
 * Lays a fresh first page over what is already loaded. Rows older than the fresh page stay, so a
 * list scrolled deep keeps its rows and position when something new arrives at the top. A
 * conversation that moved to the top is dropped from below. A row that led the inbox, flagged or
 * back from a snooze, and is not on the fresh page no longer leads it: it stays as an ordinary row
 * where its time falls among the loaded rows, and goes when that part of the list is not loaded.
 * Outside an inbox, rows below the fresh page lose their snooze status, which is not read again.
 */
function mergeHead(
  previous: ListState,
  page: ConversationPage,
  isInbox: boolean,
): Pick<ListState, "rows" | "nextCursor"> {
  const loadedBeyondHead = previous.rows.length > page.conversations.length;
  const oldest = oldestPaged(page, isInbox);
  if (page.nextCursor === null || !loadedBeyondHead || oldest === undefined) {
    return { rows: page.conversations, nextCursor: page.nextCursor };
  }
  const headIds = new Set(page.conversations.map((row) => row.conversationId));
  const oldestLoaded = previous.rows
    .filter((row) => !isInbox || !isLeadingRow(row))
    .reduce<ConversationSummary | undefined>((found, row) => {
      if (found === undefined) return row;
      return isNewer(found, row) ? row : found;
    }, undefined);
  const tail: Array<ConversationSummary> = [];
  for (const row of previous.rows) {
    if (headIds.has(row.conversationId) || !isNewer(oldest, row)) continue;
    if (!isInbox) {
      tail.push(withoutSnooze(row));
      continue;
    }
    if (!isLeadingRow(row)) {
      tail.push(row);
      continue;
    }
    const withinLoaded = oldestLoaded !== undefined && !isNewer(oldestLoaded, row);
    if (withinLoaded) tail.push(asOrdinary(row));
  }
  return { rows: [...page.conversations, ...tail], nextCursor: previous.nextCursor };
}

/**
 * Flagged inbox rows a fresh read left out while a settle is still on its way. A flag keeps a
 * settled conversation in the inbox, but Gmail settles through Trash, which no list shows.
 */
function settlingPins(
  previous: ReadonlyArray<ConversationSummary>,
  page: ConversationPage,
  readStartedAt: number,
): ReadonlyArray<ConversationSummary> {
  const pending = appAtomRegistry.get(pendingActionsAtom);
  const freshIds = new Set(page.conversations.map((row) => row.conversationId));
  return previous.filter(
    (row) =>
      row.isFlagged &&
      !freshIds.has(row.conversationId) &&
      isBeingSettled(row, pending, readStartedAt),
  );
}

export async function refreshList(listKey: ListKey): Promise<void> {
  const controller = controllers.get(listKey);
  if (controller === undefined) return;
  if (controller.headRunning) {
    controller.headAgain = true;
    return;
  }
  controller.headRunning = true;
  const requestedAt = Date.now();
  const source = listSourceFromKey(listKey);
  const wholeRange = rereadsLoadedRange(source);
  const before = readState(listKey);
  const moreWanted = wholeRange && (before.loadingMore || controller.moreWanted);
  if (wholeRange) {
    controller.generation += 1;
    controller.moreWanted = false;
  }
  const generation = controller.generation;
  const rangeCount =
    Math.max(HEAD_PAGE_SIZE, before.rows.length) + (moreWanted ? MORE_PAGE_SIZE : 0);
  const exit = await runMail(
    wholeRange ? fetchRange(source, rangeCount) : fetchPage(source, undefined, HEAD_PAGE_SIZE),
  );
  controller.headRunning = false;
  if (!controllers.has(listKey)) return;
  if (controller.generation !== generation) {
    if (controller.headAgain) {
      controller.headAgain = false;
      void refreshList(listKey);
    }
    return;
  }
  const previous = readState(listKey);
  if (wholeRange) controller.missesChange = Exit.isFailure(exit);
  if (Exit.isSuccess(exit)) {
    rememberParticipants(exit.value);
    const replaces = controller.replaceNext;
    controller.replaceNext = false;
    const isInbox = isInboxSource(source);
    const merged =
      replaces || wholeRange
        ? { rows: exit.value.conversations, nextCursor: exit.value.nextCursor }
        : mergeHead(previous, exit.value, isInbox);
    const settling = isInbox ? settlingPins(previous.rows, exit.value, requestedAt) : [];
    const settlingIds = new Set(settling.map((row) => row.conversationId));
    writeState(listKey, {
      ...previous,
      ...merged,
      rows: [...merged.rows.filter((row) => !settlingIds.has(row.conversationId)), ...settling],
      loadingMore: wholeRange ? false : previous.loadingMore,
      status: "ready",
      error: null,
      requestedAt,
    });
  } else {
    controller.moreWanted ||= moreWanted;
    writeState(listKey, {
      ...previous,
      loadingMore: wholeRange ? false : previous.loadingMore,
      status: previous.status === "ready" ? "ready" : "failed",
      error: failureOf(exit),
    });
  }
  if (controller.headAgain) {
    controller.headAgain = false;
    void refreshList(listKey);
    return;
  }
  if (controller.moreWanted && Exit.isSuccess(exit)) {
    controller.moreWanted = false;
    void loadMore(listKey);
  }
}

export async function loadMore(listKey: ListKey): Promise<void> {
  const controller = controllers.get(listKey);
  const previous = readState(listKey);
  if (controller === undefined || previous.loadingMore || previous.nextCursor === null) return;
  const rereadFirst = controller.headRunning || controller.missesChange;
  if (rereadFirst && rereadsLoadedRange(listSourceFromKey(listKey))) {
    controller.moreWanted = true;
    if (!controller.headRunning) void refreshList(listKey);
    return;
  }
  writeState(listKey, { ...previous, loadingMore: true });
  const generation = controller.generation;
  const exit = await runMail(
    fetchPage(listSourceFromKey(listKey), previous.nextCursor, MORE_PAGE_SIZE),
  );
  if (!controllers.has(listKey) || controller.generation !== generation) return;
  const current = readState(listKey);
  if (Exit.isSuccess(exit)) {
    rememberParticipants(exit.value);
    const loadedIds = new Set(current.rows.map((row) => row.conversationId));
    const added = exit.value.conversations.filter((row) => !loadedIds.has(row.conversationId));
    writeState(listKey, {
      ...current,
      rows: [...current.rows, ...added],
      nextCursor: exit.value.nextCursor,
      loadingMore: false,
    });
    return;
  }
  const error = failureOf(exit);
  if (isInvalidCursor(error)) {
    controller.generation += 1;
    writeState(listKey, { ...current, rows: [], nextCursor: null, loadingMore: false });
    void refreshList(listKey);
    return;
  }
  writeState(listKey, { ...current, loadingMore: false, error });
}

/** Whether a list has more rows on the server than it has loaded. */
export function hasMore(listKey: ListKey): boolean {
  return readState(listKey).nextCursor !== null;
}

function listIsAffected(source: ListSource, change: Extract<MailChange, { _tag: "changed" }>) {
  if (source._tag === "search" || source.scopeKey === null) return true;
  const location = locationOf(source.scopeKey);
  if (location._tag !== "mailbox") return true;
  return change.mailboxIds.length === 0 || change.mailboxIds.includes(location.mailboxId);
}

/** Whether a re-read message still belongs in the scope its list shows, as the server decides it. */
function belongsToScope(message: MessageSummary, scopeKey: ScopeKey | null): boolean {
  if (scopeKey === null) return true;
  const location = locationOf(scopeKey);
  if (location._tag === "mailbox") {
    return message.mailboxId === location.mailboxId || message.labels.includes(location.mailboxId);
  }
  if (location.accountId !== null && message.accountId !== location.accountId) return false;
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? null;
  if (allMailboxes === null) return true;
  const roleOf = (id: MessageSummary["mailboxId"]) =>
    allMailboxes.find((mailbox) => mailbox.id === id)?.role;
  const storageRole = roleOf(message.mailboxId);
  const hiddenFromFlaggedAndUnread =
    storageRole !== undefined && HIDDEN_FROM_FLAGGED_AND_UNREAD.has(storageRole);
  if (location.place === "flagged") return message.isFlagged && !hiddenFromFlaggedAndUnread;
  if (location.place === "unread") return !message.isRead && !hiddenFromFlaggedAndUnread;
  const place = location.place === "snoozed" ? "inbox" : location.place;
  const homes = [message.mailboxId, ...message.labels];
  if (homes.some((id) => roleOf(id) === place)) return true;
  return place === "archive" && isSettledByStart(message, homes.map(roleOf));
}

/** Whether inbox mail counts as settled because it arrived before where the inbox starts. */
function isSettledByStart(
  message: MessageSummary,
  roles: ReadonlyArray<MailboxRole | undefined>,
): boolean {
  const startsAt = appAtomRegistry.get(inboxStart.atom).value?.startsAt ?? null;
  if (startsAt === null || !roles.includes("inbox")) return false;
  return Date.parse(message.receivedAt) < Date.parse(startsAt);
}

function rebuildRow(
  row: ConversationSummary,
  members: ReadonlyArray<ConversationMember>,
  latest: MessageSummary,
): ConversationSummary | null {
  if (members.length === 0) return null;
  const removed = row.members.length - members.length;
  return {
    ...row,
    latest,
    messageCount: Math.max(members.length, row.messageCount - removed),
    unreadCount: members.filter((member) => !member.isRead).length,
    isFlagged: members.some((member) => member.isFlagged),
    members,
  };
}

/**
 * Rows below the fresh first page whose messages the change touched, re-read message by message.
 * A message that no longer belongs in the list's scope leaves its row, and a row left with no
 * messages is dropped.
 */
async function refreshTailRows(listKey: ListKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const state = readState(listKey);
  const changedIds = new Set(change.messageIds);
  const stale = state.rows
    .slice(HEAD_PAGE_SIZE)
    .flatMap((row) => row.members.filter((member) => changedIds.has(member.id)));
  if (stale.length === 0) return;
  const exit = await runMail(
    Effect.forEach(
      stale,
      (member) =>
        MailClient.MailClient.use((client) =>
          client[MAIL_METHODS.messagesDetail]({ message: refOf(member) }),
        ).pipe(
          Effect.map((detail) => detail.summary),
          Effect.option,
        ),
      { concurrency: 4 },
    ),
  );
  if (Exit.isFailure(exit)) return;
  const source = listSourceFromKey(listKey);
  const replacements = new Map<string, MessageSummary>();
  const leftScope = new Set<string>();
  exit.value.forEach((result, index) => {
    const asked = stale[index];
    if (asked === undefined || result._tag === "None") return;
    if (belongsToScope(result.value, source.scopeKey)) {
      replacements.set(asked.id, result.value);
    } else {
      leftScope.add(asked.id);
    }
  });
  const current = readState(listKey);
  const rows: Array<ConversationSummary> = [];
  for (const row of current.rows) {
    const touched = row.members.some(
      (member) => replacements.has(member.id) || leftScope.has(member.id),
    );
    if (!touched) {
      rows.push(row);
      continue;
    }
    const members = row.members
      .filter((member) => !leftScope.has(member.id))
      .map((member) => {
        const fresh = replacements.get(member.id);
        if (fresh === undefined) return member;
        return { ...member, isRead: fresh.isRead, isFlagged: fresh.isFlagged };
      });
    const latest = replacements.get(row.latest.id) ?? row.latest;
    const rebuilt = rebuildRow(row, members, latest);
    if (rebuilt !== null) rows.push(rebuilt);
  }
  writeState(listKey, { ...current, rows });
}

function dropRemoved(listKey: ListKey, removedIds: ReadonlySet<string>) {
  if (removedIds.size === 0) return;
  const state = readState(listKey);
  let changed = false;
  const rows: Array<ConversationSummary> = [];
  state.rows.forEach((row, index) => {
    const touched = row.members.some((member) => removedIds.has(member.id));
    if (index < HEAD_PAGE_SIZE || !touched) {
      rows.push(row);
      return;
    }
    changed = true;
    const members = row.members.filter((member) => !removedIds.has(member.id));
    const rebuilt = rebuildRow(row, members, row.latest);
    if (rebuilt !== null) rows.push(rebuilt);
  });
  if (changed) writeState(listKey, { ...state, rows });
}

/**
 * Takes conversations out of every loaded list of one kind at once, below the first page too,
 * for a snooze or a return the server has confirmed.
 */
export function dropConversations(
  conversationIds: ReadonlySet<string>,
  fromList: (source: ListSource) => boolean,
) {
  for (const listKey of Array.from(controllers.keys())) {
    if (!fromList(listSourceFromKey(listKey))) continue;
    const state = readState(listKey);
    const rows = state.rows.filter((row) => !conversationIds.has(row.conversationId));
    if (rows.length !== state.rows.length) writeState(listKey, { ...state, rows });
  }
}

/**
 * Reads every loaded list of one kind again from its first page, replacing what was loaded, for a
 * change to what the list holds at all, such as where the inbox starts.
 */
export function replaceLists(fromList: (source: ListSource) => boolean) {
  for (const [listKey, controller] of Array.from(controllers.entries())) {
    if (!fromList(listSourceFromKey(listKey))) continue;
    controller.generation += 1;
    controller.replaceNext = true;
    const state = readState(listKey);
    if (state.loadingMore) writeState(listKey, { ...state, loadingMore: false });
    void refreshList(listKey);
  }
}

/** Refreshes every live list a change touched; `null` means anything may have changed. */
export function refreshListsForChange(change: Extract<MailChange, { _tag: "changed" }> | null) {
  for (const listKey of Array.from(controllers.keys())) {
    if (change === null) {
      void refreshList(listKey);
      continue;
    }
    const source = listSourceFromKey(listKey);
    if (!listIsAffected(source, change)) continue;
    if (rereadsLoadedRange(source)) {
      void refreshList(listKey);
      continue;
    }
    dropRemoved(listKey, new Set(change.removedMessageIds));
    void refreshList(listKey);
    void refreshTailRows(listKey, change);
  }
}

export function refreshAllLists() {
  refreshListsForChange(null);
}
