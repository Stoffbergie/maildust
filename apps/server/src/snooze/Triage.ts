import {
  DEFAULT_PAGE_SIZE,
  type AccountId,
  type ConversationId,
  type ConversationPage,
  type ConversationSummary,
  type ListConversationsInput,
  type ListScope,
  type MailStoreUnavailableError,
  type ScopeCounts,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MailStore from "../store/MailStore.ts";
import { type ResolvedEntry, resolveEntries } from "./snoozeRows.ts";
import { Snoozes, hasNewMail, markOf } from "./Snoozes.ts";

interface SnoozedConversations {
  readonly conversations: ReadonlyArray<ConversationSummary>;
  readonly nextWake: number;
}

const NOTHING_SNOOZED: SnoozedConversations = { conversations: [], nextWake: Infinity };

/** How many store pages one inbox page may read while it skips rows shown elsewhere. */
const MAX_PAGE_READS = 12;

type InboxScope =
  | { readonly _tag: "unifiedInbox" }
  | { readonly _tag: "place"; readonly role: "inbox"; readonly accountId?: AccountId };

function inboxScopeOf(scope: ListScope): InboxScope | null {
  if (scope._tag === "unifiedInbox") return scope;
  if (scope._tag === "place" && scope.role === "inbox") {
    return scope.accountId === undefined
      ? { _tag: "place", role: "inbox" }
      : { _tag: "place", role: "inbox", accountId: scope.accountId };
  }
  return null;
}

function inboxOfSnoozed(accountId: AccountId | undefined): ListScope {
  if (accountId === undefined) return { _tag: "unifiedInbox" };
  return { _tag: "place", role: "inbox", accountId };
}

/** When a row sorts in the inbox: when it came back from a snooze, else its newest message. */
function sortTime(row: ConversationSummary): number {
  if (row.snooze?._tag === "returned") return Date.parse(row.snooze.wakeAt);
  return Date.parse(row.latest.receivedAt);
}

function newestFirst(left: ConversationSummary, right: ConversationSummary): number {
  return sortTime(right) - sortTime(left);
}

interface Sorted {
  /** Conversations held back under Snoozed. */
  readonly hidden: ReadonlySet<ConversationId>;
  /** Conversations back from a snooze, with their mark. */
  readonly returned: ReadonlyArray<ConversationSummary>;
}

/**
 * Splits the book's conversations for an inbox: snoozed ones are hidden unless new mail woke
 * them, and returned ones carry their mark unless new mail made them ordinary.
 */
function sortEntries(resolved: ReadonlyArray<ResolvedEntry>): Sorted {
  const hidden = new Set<ConversationId>();
  const returned: Array<ConversationSummary> = [];
  for (const { entry, rows } of resolved) {
    for (const row of rows) {
      if (hasNewMail(entry, row)) continue;
      if (entry.state === "snoozed") hidden.add(row.conversationId);
      else returned.push({ ...row, snooze: markOf(entry) });
    }
  }
  return { hidden, returned };
}

/**
 * What the inbox, the Snoozed place and their counts show once Mailbridge's own triage is laid
 * over the store: flagged conversations first, snoozed ones held back until their time, and
 * returned ones sorted by when they came back.
 */
export class Triage extends Context.Service<
  Triage,
  {
    readonly listConversations: MailStore.MailStore["Service"]["listConversations"];
    readonly countScopes: Effect.Effect<ScopeCounts, MailStoreUnavailableError>;
    readonly countInboxUnread: MailStore.MailStore["Service"]["countInboxUnread"];
  }
>()("@mailbridge/server/snooze/Triage") {}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const snoozes = yield* Snoozes;
  const withStore = Effect.provideService(MailStore.MailStore, store);

  const resolveIn = (scope: ListScope) =>
    Effect.flatMap(snoozes.entries, (entries) => resolveEntries(entries, scope)).pipe(withStore);

  /** Store pages with the flagged, snoozed and returned conversations taken out, filled to the limit. */
  const ordinaryPage = Effect.fn("Triage.ordinaryPage")(function* (
    input: ListConversationsInput,
    skipped: ReadonlySet<ConversationId>,
  ) {
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    const kept: Array<ConversationSummary> = [];
    let cursor = input.cursor;
    let nextCursor: ConversationPage["nextCursor"] = null;
    for (let reads = 0; reads < MAX_PAGE_READS; reads += 1) {
      const page = yield* store.listConversations({
        scope: input.scope,
        limit: limit - kept.length,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.conversations) {
        if (row.isFlagged || skipped.has(row.conversationId)) continue;
        kept.push(row);
      }
      nextCursor = page.nextCursor;
      if (nextCursor === null || kept.length >= limit) break;
      cursor = nextCursor;
    }
    return { conversations: kept, nextCursor };
  });

  const inboxPage = Effect.fn("Triage.inboxPage")(function* (
    input: ListConversationsInput,
    scope: InboxScope,
  ) {
    const { hidden, returned } = sortEntries(yield* resolveIn(scope));
    const skipped = new Set([...hidden, ...returned.map((row) => row.conversationId)]);
    const ordinary = yield* ordinaryPage(input, skipped);
    if (input.cursor !== undefined) return ordinary;
    const flaggedIds = (yield* store.flaggedConversationIds(scope)).filter(
      (conversationId) => !hidden.has(conversationId),
    );
    const marks = new Map(returned.map((row) => [row.conversationId, row.snooze]));
    const flagged = (yield* store.conversationsByIds(scope, flaggedIds)).map((row) => {
      const mark = marks.get(row.conversationId);
      return mark === undefined ? row : { ...row, snooze: mark };
    });
    const flaggedSet = new Set(flagged.map((row) => row.conversationId));
    const rest = [
      ...returned.filter((row) => !flaggedSet.has(row.conversationId)),
      ...ordinary.conversations,
    ].sort(newestFirst);
    return {
      conversations: [...flagged.sort(newestFirst), ...rest],
      nextCursor: ordinary.nextCursor,
    };
  });

  const snoozedPage = Effect.fn("Triage.snoozedPage")(function* (
    input: ListConversationsInput,
    accountId: AccountId | undefined,
  ) {
    if (input.cursor !== undefined) return { conversations: [], nextCursor: null };
    const scope = inboxOfSnoozed(accountId);
    const resolved = yield* resolveIn(scope);
    const seen = new Set<ConversationId>();
    const rows: Array<ConversationSummary> = [];
    for (const { entry, rows: found } of resolved) {
      if (entry.state !== "snoozed") continue;
      for (const row of found) {
        if (hasNewMail(entry, row) || seen.has(row.conversationId)) continue;
        seen.add(row.conversationId);
        rows.push({ ...row, snooze: markOf(entry) });
      }
    }
    rows.sort((left, right) => {
      const leftWake = left.snooze === undefined ? 0 : Date.parse(left.snooze.wakeAt);
      const rightWake = right.snooze === undefined ? 0 : Date.parse(right.snooze.wakeAt);
      return leftWake - rightWake;
    });
    return { conversations: rows, nextCursor: null };
  });

  const snoozedInUnifiedInbox = resolveIn({ _tag: "unifiedInbox" }).pipe(
    Effect.map((resolved): SnoozedConversations => {
      const conversations = new Map<ConversationId, ConversationSummary>();
      let nextWake = Infinity;
      for (const { entry, rows } of resolved) {
        if (entry.state !== "snoozed") continue;
        for (const row of rows) {
          if (hasNewMail(entry, row)) continue;
          conversations.set(row.conversationId, row);
          nextWake = Math.min(nextWake, Date.parse(entry.wakeAt));
        }
      }
      return { conversations: [...conversations.values()], nextWake };
    }),
    Effect.catchTags({
      AccountNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
      MailboxNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
      InvalidCursorError: () => Effect.succeed(NOTHING_SNOOZED),
    }),
  );

  return Triage.of({
    listConversations: Effect.fn("Triage.listConversations")(function* (input) {
      const scope = input.scope;
      if (scope._tag === "snoozed") return yield* snoozedPage(input, scope.accountId);
      const inbox = inboxScopeOf(scope);
      if (inbox === null) return yield* store.listConversations(input);
      return yield* inboxPage(input, inbox);
    }),
    countScopes: Effect.gen(function* () {
      const counts = yield* store.countScopes;
      const inbox = yield* store.countInboxConversations;
      const snoozed = yield* snoozedInUnifiedInbox;
      const nextWakeAt = Number.isFinite(snoozed.nextWake)
        ? DateTime.formatIso(DateTime.makeUnsafe(snoozed.nextWake))
        : null;
      return {
        ...counts,
        inbox: Math.max(0, inbox - snoozed.conversations.length),
        snoozed: snoozed.conversations.length,
        nextWakeAt,
      };
    }).pipe(Effect.withSpan("Triage.countScopes")),
    countInboxUnread: Effect.gen(function* () {
      const count = yield* store.countInboxUnread;
      const snoozed = yield* snoozedInUnifiedInbox;
      const unreadSnoozed = snoozed.conversations.filter((row) => row.unreadCount > 0).length;
      return { conversations: Math.max(0, count.conversations - unreadSnoozed) };
    }).pipe(Effect.withSpan("Triage.countInboxUnread")),
  });
});

export const layer = Layer.effect(Triage, make);
