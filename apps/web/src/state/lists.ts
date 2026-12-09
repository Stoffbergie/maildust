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
  type MessageId,
  type MessageSummary,
} from "@maildust/contracts";
import { inboxPlacementOf, listOf, placementOf } from "@maildust/shared/placement";
import { inboxSortTime, isBack, stateOf } from "@maildust/shared/threadStatus";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { isWindowHidden, subscribeWindowActivity } from "../lib/windowActivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { rememberAddresses } from "./contacts";
import { failureOf } from "./loadable";
import { inboxStart, mailboxes } from "./mailData";
import { isInboxSource, orderInbox } from "./inboxOrder";
import { applyPendingToRows, isBeingSettled, pendingActionsAtom } from "./pending";
import { conversationViewKey, refreshConversationView } from "./reader";
import { factsOfRow, factsWhereFound } from "./rowPlacement";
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
const BACKGROUND_REFRESH_DELAY_MILLIS = 1_500;
const HIDDEN_FROM_FLAGGED = new Set<MailboxRole>(["trash", "junk", "drafts"]);
const HIDDEN_FROM_UNREAD = new Set<MailboxRole>(["trash", "junk", "sent", "drafts"]);

export interface ListState {
  readonly status: "loading" | "ready" | "failed";
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly nextCursor: MessageCursor | null;
  /** The oldest row of the page `nextCursor` came with, where the rows read so far end. */
  readonly readThrough: ConversationSummary | null;
  readonly loadingMore: boolean;
  readonly error: unknown;
  /** When the request behind the newest rows started. */
  readonly requestedAt: number;
}

const INITIAL_STATE: ListState = {
  status: "loading",
  rows: [],
  nextCursor: null,
  readThrough: null,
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
  backgroundTimer: ReturnType<typeof setTimeout> | null;
  pendingTailChange: Extract<MailChange, { _tag: "changed" }> | null;
  deferredWhileHidden: boolean;
}

const controllers = new Map<ListKey, ListController>();
let activeListKey: ListKey | null = null;
let visibilitySubscribed = false;

function scheduleBackgroundRefresh(listKey: ListKey, controller: ListController) {
  cancelBackgroundRefresh(controller);
  controller.backgroundTimer = setTimeout(() => {
    flushListRefresh(listKey, controller);
  }, BACKGROUND_REFRESH_DELAY_MILLIS);
}

function flushHiddenLists() {
  if (activeListKey !== null) {
    const active = controllers.get(activeListKey);
    if (active !== undefined && active.deferredWhileHidden) {
      flushListRefresh(activeListKey, active);
    }
  }
  for (const [listKey, controller] of Array.from(controllers.entries())) {
    if (listKey === activeListKey || !controller.deferredWhileHidden) continue;
    scheduleBackgroundRefresh(listKey, controller);
  }
}

function ensureVisibilitySubscribed() {
  if (visibilitySubscribed) return;
  visibilitySubscribed = true;
  subscribeWindowActivity((activity) => {
    if (!activity.hidden) flushHiddenLists();
  });
}

function cancelBackgroundRefresh(controller: ListController) {
  if (controller.backgroundTimer === null) return;
  clearTimeout(controller.backgroundTimer);
  controller.backgroundTimer = null;
}

function flushListRefresh(listKey: ListKey, controller: ListController) {
  cancelBackgroundRefresh(controller);
  controller.deferredWhileHidden = false;
  const tailChange = controller.pendingTailChange;
  controller.pendingTailChange = null;
  void refreshList(listKey);
  if (tailChange !== null) void refreshTailRows(listKey, tailChange);
}

/** Marks the list on screen so mail changes refresh it first, flushing any deferred update. */
export function setActiveListKey(listKey: ListKey) {
  activeListKey = listKey;
  const controller = controllers.get(listKey);
  if (controller === undefined) return;
  if (
    controller.backgroundTimer === null &&
    (!controller.deferredWhileHidden || isWindowHidden())
  ) {
    return;
  }
  flushListRefresh(listKey, controller);
}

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
      const controller: ListController = {
        headRunning: false,
        headAgain: false,
        generation: 0,
        replaceNext: false,
        moreWanted: false,
        missesChange: false,
        backgroundTimer: null,
        pendingTailChange: null,
        deferredWhileHidden: false,
      };
      ensureVisibilitySubscribed();
      controllers.set(listKey, controller);
      get.addFinalizer(() => {
        cancelBackgroundRefresh(controller);
        controllers.delete(listKey);
      });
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

function isInboxSearch(source: ListSource): boolean {
  if (source._tag !== "search" || source.scopeKey === null) return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "inbox";
}

/**
 * Whether a change re-reads every row the list has loaded instead of only its first page. Settled
 * orders rows by when they were settled, so a change can move or add a row anywhere in what is
 * loaded, where a first page never reaches. A search in the inbox leads with its flagged matches,
 * which can be older than the rest of its first page and say nothing about where that page ends.
 */
function rereadsLoadedRange(source: ListSource): boolean {
  return isSettledSource(source) || isInboxSearch(source);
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

/**
 * Whether the inbox places a conversation there once its flag is `flagged`. A row marked back
 * keeps its inbox mail until the next read, as the server marks one only while it has some. A
 * snooze is left to the snooze overrides, so any other row counts as not snoozed.
 */
function isPlacedInInbox(row: ConversationSummary, flagged: boolean): boolean {
  if (isBack(stateOf(row.snooze))) {
    return listOf(placementOf(factsWhereFound(row, flagged, "recentInbox"))) === "inbox";
  }
  const facts = factsOfRow(row, flagged, "recentInbox");
  return listOf(placementOf({ ...facts, state: "none" })) === "inbox";
}

/**
 * Whether a list leaves a conversation out once its flag is `flagged`: the inbox shows it only
 * where it is placed in the inbox, and Settled only where it shows in Settled.
 */
export function isOutsideList(
  row: ConversationSummary,
  flagged: boolean,
  source: ListSource,
): boolean {
  if (isInboxSource(source)) return !isPlacedInInbox(row, flagged);
  if (!isSettledSource(source)) return false;
  return listOf(placementOf(factsWhereFound(row, flagged, "archiveOnly"))) !== "settled";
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
 * The page's oldest row in the store's own order, where rows at the same time sort by their newest
 * message. An inbox's first page also carries its flagged and returned conversations, which can be
 * older than the rest and say nothing about where the page ends.
 */
function oldestPaged(page: ConversationPage, isInbox: boolean): ConversationSummary | undefined {
  const paged = isInbox
    ? page.conversations.filter((row) => !isLeadingRow(row))
    : page.conversations;
  const sortTime = isInbox ? pageSortTime : rowTime;
  const isOlder = (row: ConversationSummary, than: ConversationSummary) => {
    if (sortTime(row) !== sortTime(than)) return sortTime(row) < sortTime(than);
    return Number(row.latest.id) < Number(than.latest.id);
  };
  return paged.reduce<ConversationSummary | undefined>((oldest, row) => {
    if (oldest === undefined) return row;
    return isOlder(row, oldest) ? row : oldest;
  }, undefined);
}

/** Whether a row leads the inbox only because it is flagged or back from a snooze. */
function isLeadingRow(row: ConversationSummary): boolean {
  return inboxPlacementOf(row) !== "recent";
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
): Pick<ListState, "rows" | "nextCursor" | "readThrough"> {
  const loadedBeyondHead = previous.rows.length > page.conversations.length;
  const oldest = oldestPaged(page, isInbox);
  if (page.nextCursor === null || !loadedBeyondHead || oldest === undefined) {
    return { rows: page.conversations, nextCursor: page.nextCursor, readThrough: oldest ?? null };
  }
  const headIds = new Set(page.conversations.map((row) => row.conversationId));
  const readThrough = previous.readThrough;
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
    const allLoaded = previous.nextCursor === null;
    const withinLoaded = allLoaded || (readThrough !== null && !isNewer(readThrough, row));
    if (withinLoaded) tail.push(asOrdinary(row));
  }
  return { rows: [...page.conversations, ...tail], nextCursor: previous.nextCursor, readThrough };
}

/** Whether the inbox still shows a row once its mail is settled: a flag keeps it there. */
function staysWhenSettled(row: ConversationSummary): boolean {
  return (
    listOf(placementOf({ mail: "archiveOnly", state: "none", flagged: row.isFlagged })) === "inbox"
  );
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
      staysWhenSettled(row) &&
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
        ? {
            rows: exit.value.conversations,
            nextCursor: exit.value.nextCursor,
            readThrough: oldestPaged(exit.value, isInbox) ?? null,
          }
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
    const previousById = new Map(previous.rows.map((row) => [row.conversationId, row]));
    if (previous.status === "ready") {
      for (const row of exit.value.conversations) {
        const prior = previousById.get(row.conversationId);
        if (
          prior === undefined ||
          prior.latest.id !== row.latest.id ||
          prior.messageCount !== row.messageCount
        ) {
          refreshConversationView(conversationViewKey(row.conversationId, listKey));
        }
      }
    }
    if (isInbox && !replaces && !wholeRange) {
      const notSettling = previous.rows.filter((row) => !settlingIds.has(row.conversationId));
      void replaceDemoted(listKey, notSettling, exit.value);
    }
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
      readThrough:
        oldestPaged(exit.value, isInboxSource(listSourceFromKey(listKey))) ?? current.readThrough,
      loadingMore: false,
    });
    return;
  }
  const error = failureOf(exit);
  if (isInvalidCursor(error)) {
    controller.generation += 1;
    writeState(listKey, {
      ...current,
      rows: [],
      nextCursor: null,
      readThrough: null,
      loadingMore: false,
    });
    void refreshList(listKey);
    return;
  }
  writeState(listKey, { ...current, loadingMore: false, error });
}

/** Whether a list has more rows on the server than it has loaded. */
export function hasMore(listKey: ListKey): boolean {
  return readState(listKey).nextCursor !== null;
}

function placeMatchesMailbox(
  place: Extract<ReturnType<typeof locationOf>, { _tag: "place" }>["place"],
  role: MailboxRole,
): boolean {
  switch (place) {
    case "inbox":
    case "flagged":
      return !HIDDEN_FROM_FLAGGED.has(role);
    case "unread":
      return !HIDDEN_FROM_UNREAD.has(role);
    case "archive":
      return role === "archive" || role === "inbox";
    case "snoozed":
      return role === "inbox";
    default:
      return role === place;
  }
}

function listIsAffected(source: ListSource, change: Extract<MailChange, { _tag: "changed" }>) {
  if (change.accountsChanged || change.mailboxIds.length === 0) return true;
  if (source._tag === "search" || source.scopeKey === null) return true;
  const location = locationOf(source.scopeKey);
  if (location._tag === "mailbox") return change.mailboxIds.includes(location.mailboxId);
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? null;
  if (allMailboxes === null) return true;
  const knownIds = new Set(allMailboxes.map((mailbox) => mailbox.id));
  if (change.mailboxIds.some((id) => !knownIds.has(id))) return true;
  return allMailboxes.some(
    (mailbox) =>
      (location.accountId === null || mailbox.accountId === location.accountId) &&
      placeMatchesMailbox(location.place, mailbox.role) &&
      change.mailboxIds.includes(mailbox.id),
  );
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
  const isHidden = (hidden: ReadonlySet<MailboxRole>) =>
    storageRole !== undefined && hidden.has(storageRole);
  if (location.place === "flagged") return message.isFlagged && !isHidden(HIDDEN_FROM_FLAGGED);
  if (location.place === "unread") return !message.isRead && !isHidden(HIDDEN_FROM_UNREAD);
  const place = location.place === "snoozed" ? "inbox" : location.place;
  const homes = [message.mailboxId, ...message.labels];
  const isSentMail = message.labels.some((id) => roleOf(id) === "sent");
  if (place === "archive" && isSentMail && roleOf(message.mailboxId) === "archive") {
    return isSettledByStart(message, homes.map(roleOf));
  }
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
 * The row as its list shows it from its messages re-read: those that left the list's scope go,
 * and its newest remaining message places it. A message that could not be read stays as it was.
 */
function asListShowsIt(
  row: ConversationSummary,
  fresh: ReadonlyMap<string, MessageSummary>,
  scopeKey: ScopeKey | null,
): ConversationSummary | null {
  const kept = row.members.filter((member) => {
    const now = fresh.get(member.id);
    return now === undefined || belongsToScope(now, scopeKey);
  });
  const members = kept.map((member) => {
    const now = fresh.get(member.id);
    if (now === undefined) return member;
    const { mailboxId, labels, isRead, isFlagged } = now;
    return { ...member, mailboxId, labels, isRead, isFlagged };
  });
  const newest = kept.reduce<MessageSummary | undefined>((found, member) => {
    const now = fresh.get(member.id);
    if (now === undefined) return found;
    if (found === undefined || Date.parse(now.receivedAt) > Date.parse(found.receivedAt))
      return now;
    return found;
  }, undefined);
  return rebuildRow(row, members, newest ?? row.latest);
}

/**
 * Rows that led the inbox and are missing from a fresh first page, re-read message by message and
 * placed again from where their mail is now. One whose flag was cleared and whose mail left the
 * inbox elsewhere goes, instead of staying as an ordinary row. A row a later read changed in the
 * meantime is left to that read.
 */
async function replaceDemoted(
  listKey: ListKey,
  previous: ReadonlyArray<ConversationSummary>,
  page: ConversationPage,
) {
  const freshIds = new Set(page.conversations.map((row) => row.conversationId));
  const demotedIds = new Set(
    previous
      .filter((row) => isLeadingRow(row) && !freshIds.has(row.conversationId))
      .map((row) => row.conversationId),
  );
  const demoted = new Map(
    readState(listKey)
      .rows.filter((row) => demotedIds.has(row.conversationId))
      .map((row) => [row.conversationId, row]),
  );
  if (demoted.size === 0) return;
  const toRead = [...demoted.values()].flatMap((row) => row.members);
  const exit = await runMail(
    Effect.forEach(
      toRead,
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
  const fresh = new Map<string, MessageSummary>();
  exit.value.forEach((result, index) => {
    const asked = toRead[index];
    if (asked !== undefined && result._tag === "Some") fresh.set(asked.id, result.value);
  });
  const source = listSourceFromKey(listKey);
  const current = readState(listKey);
  const rows = current.rows.flatMap((row) => {
    if (demoted.get(row.conversationId) !== row) return [row];
    const placed = asListShowsIt(row, fresh, source.scopeKey);
    if (placed === null || isOutsideList(placed, placed.isFlagged, source)) return [];
    const pastLoaded = current.readThrough !== null && isNewer(current.readThrough, placed);
    if (current.nextCursor !== null && pastLoaded) return [];
    return [placed];
  });
  writeState(listKey, { ...current, rows });
}

/**
 * Rows below the fresh first page whose messages the change touched, re-read message by message.
 * A message that no longer belongs in the list's scope leaves its row, and a row left with no
 * messages is dropped. A row whose newest message changed or went is re-read whole and placed by
 * its newest message still in the list, and read again if it changed while it was being read but
 * still shows the same newest message.
 */
async function refreshTailRows(listKey: ListKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const state = readState(listKey);
  const changedIds = new Set(change.messageIds);
  const removedIds = new Set(change.removedMessageIds);
  const tail = state.rows.slice(HEAD_PAGE_SIZE);
  const replaced = new Map(
    tail
      .filter((row) => changedIds.has(row.latest.id) || removedIds.has(row.latest.id))
      .map((row) => [row.conversationId, row]),
  );
  const stale = tail.flatMap((row) =>
    replaced.has(row.conversationId)
      ? row.members
      : row.members.filter((member) => changedIds.has(member.id)),
  );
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
  const fresh = new Map<string, MessageSummary>();
  const replacements = new Map<string, MessageSummary>();
  const leftScope = new Set<string>();
  exit.value.forEach((result, index) => {
    const asked = stale[index];
    if (asked === undefined || result._tag === "None") return;
    fresh.set(asked.id, result.value);
    if (belongsToScope(result.value, source.scopeKey)) {
      replacements.set(asked.id, result.value);
    } else {
      leftScope.add(asked.id);
    }
  });
  const current = readState(listKey);
  const rows: Array<ConversationSummary> = [];
  const readAgain: Array<MessageId> = [];
  for (const row of current.rows) {
    const read = replaced.get(row.conversationId);
    if (read !== undefined && read !== row) {
      if (row.latest.id === read.latest.id) readAgain.push(row.latest.id);
      rows.push(row);
      continue;
    }
    if (read !== undefined) {
      const placed = asListShowsIt(row, fresh, source.scopeKey);
      if (placed !== null) rows.push(placed);
      continue;
    }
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
  if (readAgain.length > 0) {
    void refreshTailRows(listKey, { ...change, messageIds: [], removedMessageIds: readAgain });
  }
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

function mergeTailChanges(
  left: Extract<MailChange, { _tag: "changed" }> | null,
  right: Extract<MailChange, { _tag: "changed" }>,
): Extract<MailChange, { _tag: "changed" }> {
  if (left === null) return right;
  return {
    _tag: "changed",
    sequence: right.sequence,
    mailboxIds: Array.from(new Set([...left.mailboxIds, ...right.mailboxIds])),
    messageIds: Array.from(new Set([...left.messageIds, ...right.messageIds])),
    removedMessageIds: Array.from(new Set([...left.removedMessageIds, ...right.removedMessageIds])),
    messageKeys: Array.from(new Set([...left.messageKeys, ...right.messageKeys])),
    accountsChanged: left.accountsChanged || right.accountsChanged,
  };
}

function applyListChange(
  listKey: ListKey,
  change: Extract<MailChange, { _tag: "changed" }> | null,
) {
  const controller = controllers.get(listKey);
  if (controller === undefined) return;
  if (change === null) {
    cancelBackgroundRefresh(controller);
    controller.pendingTailChange = null;
    if (isWindowHidden()) {
      controller.deferredWhileHidden = true;
      return;
    }
    controller.deferredWhileHidden = false;
    void refreshList(listKey);
    return;
  }
  const source = listSourceFromKey(listKey);
  if (!listIsAffected(source, change)) return;
  const rereadsWholeRange = rereadsLoadedRange(source);
  if (!rereadsWholeRange) dropRemoved(listKey, new Set(change.removedMessageIds));
  controller.pendingTailChange = rereadsWholeRange
    ? null
    : mergeTailChanges(controller.pendingTailChange, change);
  if (isWindowHidden()) {
    cancelBackgroundRefresh(controller);
    controller.deferredWhileHidden = true;
    return;
  }
  if (listKey === activeListKey) {
    flushListRefresh(listKey, controller);
    return;
  }
  scheduleBackgroundRefresh(listKey, controller);
}

/** Refreshes every live list a change touched; `null` means anything may have changed. */
export function refreshListsForChange(change: Extract<MailChange, { _tag: "changed" }> | null) {
  const keys = Array.from(controllers.keys());
  if (activeListKey !== null && controllers.has(activeListKey)) {
    applyListChange(activeListKey, change);
  }
  for (const listKey of keys) {
    if (listKey === activeListKey) continue;
    applyListChange(listKey, change);
  }
}

export function refreshAllLists() {
  refreshListsForChange(null);
}
