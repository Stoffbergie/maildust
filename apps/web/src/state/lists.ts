import {
  InvalidCursorError,
  MAIL_METHODS,
  type MailChange,
  type MailboxRole,
  type MessageCursor,
  type MessagePage,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { applyPendingToList, pendingActionsAtom } from "./pending";
import { rememberAddresses } from "./contacts";
import { failureOf } from "./loadable";
import { mailboxes } from "./mailData";
import {
  FLAGGED_KEY,
  type ListKey,
  type ListSource,
  type ScopeKey,
  UNREAD_KEY,
  listSourceFromKey,
  mailboxIdFromScopeKey,
  refOf,
  scopeFromKey,
} from "./scopes";

const HEAD_PAGE_SIZE = 100;
const MORE_PAGE_SIZE = 200;
const MAX_TAIL_REFRESHES = 20;
const SCOPE_IDLE_TTL = "10 minutes";
const SEARCH_IDLE_TTL = "1 minute";
const HIDDEN_FROM_FLAGGED_AND_UNREAD = new Set<MailboxRole>(["trash", "junk", "sent", "drafts"]);

export interface ListState {
  readonly status: "loading" | "ready" | "failed";
  readonly messages: ReadonlyArray<MessageSummary>;
  readonly nextCursor: MessageCursor | null;
  readonly loadingMore: boolean;
  readonly error: unknown;
  /** When the request behind the newest rows started. */
  readonly requestedAt: number;
}

const INITIAL_STATE: ListState = {
  status: "loading",
  messages: [],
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
}

const controllers = new Map<ListKey, ListController>();

function fetchPage(source: ListSource, cursor: MessageCursor | undefined, limit: number) {
  return MailClient.MailClient.use((client) => {
    const cursorInput = cursor === undefined ? {} : { cursor };
    if (source._tag === "search") {
      const scopeInput = source.scopeKey === null ? {} : { scope: scopeFromKey(source.scopeKey) };
      return client[MAIL_METHODS.messagesSearch]({
        query: source.query,
        limit,
        ...scopeInput,
        ...cursorInput,
      });
    }
    return client[MAIL_METHODS.messagesList]({
      scope: scopeFromKey(source.scopeKey),
      limit,
      ...cursorInput,
    });
  });
}

export const listStateFamily = Atom.family((listKey: ListKey) => {
  const source = listSourceFromKey(listKey);
  return Atom.writable(
    (get) => {
      controllers.set(listKey, { headRunning: false, headAgain: false, generation: 0 });
      get.addFinalizer(() => controllers.delete(listKey));
      queueMicrotask(() => void refreshList(listKey));
      return INITIAL_STATE;
    },
    (context, value: ListState) => context.setSelf(value),
  ).pipe(Atom.setIdleTTL(source._tag === "search" ? SEARCH_IDLE_TTL : SCOPE_IDLE_TTL));
});

/** The list as it should look now: loaded rows with actions still on their way already applied. */
export const visibleListFamily = Atom.family((listKey: ListKey) =>
  Atom.make((get) => {
    const state = get(listStateFamily(listKey));
    const pending = get(pendingActionsAtom);
    const messages = applyPendingToList(
      state.messages,
      pending,
      listSourceFromKey(listKey),
      state.requestedAt,
    );
    if (messages === state.messages) return state;
    return { ...state, messages };
  }),
);

function readState(listKey: ListKey): ListState {
  return appAtomRegistry.get(listStateFamily(listKey));
}

function writeState(listKey: ListKey, next: ListState) {
  if (!controllers.has(listKey)) return;
  appAtomRegistry.set(listStateFamily(listKey), next);
}

function isNewer(left: MessageSummary, right: MessageSummary): boolean {
  if (left.receivedAt === right.receivedAt) return Number(left.id) > Number(right.id);
  return left.receivedAt > right.receivedAt;
}

/**
 * Lays a fresh first page over what is already loaded. Rows older than the fresh page stay, so a
 * list scrolled deep keeps its rows and position when something new arrives at the top.
 */
function mergeHead(
  previous: ListState,
  page: MessagePage,
): Pick<ListState, "messages" | "nextCursor"> {
  const loadedBeyondHead = previous.messages.length > page.messages.length;
  const oldest = page.messages.at(-1);
  if (page.nextCursor === null || !loadedBeyondHead || oldest === undefined) {
    return { messages: page.messages, nextCursor: page.nextCursor };
  }
  const headIds = new Set(page.messages.map((message) => message.id));
  const tail = previous.messages.filter(
    (message) => !headIds.has(message.id) && isNewer(oldest, message),
  );
  return { messages: [...page.messages, ...tail], nextCursor: previous.nextCursor };
}

export async function refreshList(listKey: ListKey): Promise<void> {
  const controller = controllers.get(listKey);
  if (controller === undefined) return;
  if (controller.headRunning) {
    controller.headAgain = true;
    return;
  }
  controller.headRunning = true;
  const generation = controller.generation;
  const requestedAt = Date.now();
  const exit = await runMail(fetchPage(listSourceFromKey(listKey), undefined, HEAD_PAGE_SIZE));
  controller.headRunning = false;
  if (!controllers.has(listKey) || controller.generation !== generation) return;
  const previous = readState(listKey);
  if (Exit.isSuccess(exit)) {
    rememberAddresses(exit.value.messages.map((message) => message.from));
    const merged = mergeHead(previous, exit.value);
    writeState(listKey, {
      ...previous,
      ...merged,
      status: "ready",
      error: null,
      requestedAt,
    });
  } else {
    writeState(listKey, {
      ...previous,
      status: previous.status === "ready" ? "ready" : "failed",
      error: failureOf(exit),
    });
  }
  if (controller.headAgain) {
    controller.headAgain = false;
    void refreshList(listKey);
  }
}

export async function loadMore(listKey: ListKey): Promise<void> {
  const controller = controllers.get(listKey);
  const previous = readState(listKey);
  if (controller === undefined || previous.loadingMore || previous.nextCursor === null) return;
  writeState(listKey, { ...previous, loadingMore: true });
  const generation = controller.generation;
  const exit = await runMail(
    fetchPage(listSourceFromKey(listKey), previous.nextCursor, MORE_PAGE_SIZE),
  );
  if (!controllers.has(listKey) || controller.generation !== generation) return;
  const current = readState(listKey);
  if (Exit.isSuccess(exit)) {
    rememberAddresses(exit.value.messages.map((message) => message.from));
    const loadedIds = new Set(current.messages.map((message) => message.id));
    const added = exit.value.messages.filter((message) => !loadedIds.has(message.id));
    writeState(listKey, {
      ...current,
      messages: [...current.messages, ...added],
      nextCursor: exit.value.nextCursor,
      loadingMore: false,
    });
    return;
  }
  const error = failureOf(exit);
  if (isInvalidCursor(error)) {
    controller.generation += 1;
    writeState(listKey, { ...current, messages: [], nextCursor: null, loadingMore: false });
    void refreshList(listKey);
    return;
  }
  writeState(listKey, { ...current, loadingMore: false, error });
}

function listIsAffected(source: ListSource, change: Extract<MailChange, { _tag: "changed" }>) {
  if (source._tag === "search" || source.scopeKey === null) return true;
  const mailboxId = mailboxIdFromScopeKey(source.scopeKey);
  if (mailboxId === null) return true;
  return change.mailboxIds.includes(mailboxId);
}

/** Whether a re-read row still belongs in the scope its list shows, as the server decides it. */
function belongsToScope(message: MessageSummary, scopeKey: ScopeKey | null): boolean {
  if (scopeKey === null) return true;
  const mailboxId = mailboxIdFromScopeKey(scopeKey);
  if (mailboxId !== null) {
    return message.mailboxId === mailboxId || message.labels.includes(mailboxId);
  }
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? null;
  if (allMailboxes === null) return true;
  const roleOf = (id: MessageSummary["mailboxId"]) =>
    allMailboxes.find((mailbox) => mailbox.id === id)?.role;
  const storageRole = roleOf(message.mailboxId);
  const hiddenFromFlaggedAndUnread =
    storageRole !== undefined && HIDDEN_FROM_FLAGGED_AND_UNREAD.has(storageRole);
  if (scopeKey === FLAGGED_KEY) return message.isFlagged && !hiddenFromFlaggedAndUnread;
  if (scopeKey === UNREAD_KEY) return !message.isRead && !hiddenFromFlaggedAndUnread;
  return [message.mailboxId, ...message.labels].some((id) => roleOf(id) === "inbox");
}

/**
 * Rows below the fresh first page that the change touched, re-read one by one. A row that no
 * longer belongs in the list's scope is dropped.
 */
async function refreshTailRows(listKey: ListKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const state = readState(listKey);
  const changedIds = new Set(change.messageIds);
  const stale = state.messages
    .slice(HEAD_PAGE_SIZE)
    .filter((message) => changedIds.has(message.id))
    .slice(0, MAX_TAIL_REFRESHES);
  if (stale.length === 0) return;
  const exit = await runMail(
    Effect.forEach(
      stale,
      (message) =>
        MailClient.MailClient.use((client) =>
          client[MAIL_METHODS.messagesDetail]({ message: refOf(message) }),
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
  for (const result of exit.value) {
    if (result._tag === "None") continue;
    if (belongsToScope(result.value, source.scopeKey)) {
      replacements.set(result.value.id, result.value);
    } else {
      leftScope.add(result.value.id);
    }
  }
  const current = readState(listKey);
  writeState(listKey, {
    ...current,
    messages: current.messages
      .filter((message) => !leftScope.has(message.id))
      .map((message) => replacements.get(message.id) ?? message),
  });
}

function dropRemoved(listKey: ListKey, removedIds: ReadonlySet<string>) {
  if (removedIds.size === 0) return;
  const state = readState(listKey);
  const kept = state.messages.filter(
    (message, index) => index < HEAD_PAGE_SIZE || !removedIds.has(message.id),
  );
  if (kept.length === state.messages.length) return;
  writeState(listKey, { ...state, messages: kept });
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
    dropRemoved(listKey, new Set(change.removedMessageIds));
    void refreshList(listKey);
    void refreshTailRows(listKey, change);
  }
}

export function refreshAllLists() {
  refreshListsForChange(null);
}
