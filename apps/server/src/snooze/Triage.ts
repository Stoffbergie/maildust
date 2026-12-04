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
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { settledPage } from "../settle/settledPage.ts";
import { Settles } from "../settle/Settles.ts";
import * as MailStore from "../store/MailStore.ts";
import { type ResolvedEntry, resolveEntries } from "./snoozeRows.ts";
import { InboxStart } from "../inboxStart/InboxStart.ts";
import { Snoozes, hasNewMail, markOf, returnedAfterNewMail, wokeBelowStart } from "./Snoozes.ts";

interface SnoozedConversations {
  readonly conversations: ReadonlyArray<ConversationSummary>;
  readonly nextWake: number;
  /** Conversations back from a snooze and still marked. */
  readonly returned: ReadonlyArray<ConversationId>;
}

const NOTHING_SNOOZED: SnoozedConversations = {
  conversations: [],
  nextWake: Infinity,
  returned: [],
};
const UNIFIED_INBOX = { _tag: "unifiedInbox" } as const;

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

/** Where an inbox's conversations go once they are settled. */
function settledOf(scope: InboxScope): ListScope {
  if (scope._tag === "unifiedInbox") return { _tag: "place", role: "archive" };
  return { ...scope, role: "archive" };
}

function inboxOfSnoozed(accountId: AccountId | undefined): ListScope {
  if (accountId === undefined) return { _tag: "unifiedInbox" };
  return { _tag: "place", role: "inbox", accountId };
}

/** When a row sorts in the inbox: when it came back from a snooze, else its newest message. */
function sortTime(row: ConversationSummary): number {
  if (row.snooze !== undefined && row.snooze._tag !== "snoozed")
    return Date.parse(row.snooze.wakeAt);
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
 * them, and returned ones carry their mark unless new mail made them ordinary. New mail that
 * leaves a conversation older than where the inbox starts marks it as back instead, so it shows.
 */
function sortEntries(
  resolved: ReadonlyArray<ResolvedEntry>,
  startsAt: string | null,
  nowIso: string,
): Sorted {
  const hidden = new Set<ConversationId>();
  const returned: Array<ConversationSummary> = [];
  for (const { entry, rows } of resolved) {
    for (const row of rows) {
      if (wokeBelowStart(entry, row, startsAt)) {
        returned.push({ ...row, snooze: markOf(returnedAfterNewMail(entry, row, nowIso)) });
        continue;
      }
      if (hasNewMail(entry, row)) continue;
      if (entry.state === "snoozed") hidden.add(row.conversationId);
      else returned.push({ ...row, snooze: markOf(entry) });
    }
  }
  return { hidden, returned };
}

/**
 * What the inbox, the Snoozed place and their counts show once Maildust's own triage is laid
 * over the store: flagged conversations first, snoozed ones held back until their time, and
 * returned ones sorted by when they came back.
 */
export class Triage extends Context.Service<
  Triage,
  {
    readonly listConversations: MailStore.MailStore["Service"]["listConversations"];
    readonly countScopes: Effect.Effect<ScopeCounts, MailStoreUnavailableError>;
    readonly countInboxUnread: MailStore.MailStore["Service"]["countInboxUnread"];
    /** How many conversations the server's inboxes hold, older mail included. */
    readonly allInboxConversations: MailStore.MailStore["Service"]["countInboxConversations"];
  }
>()("@maildust/server/snooze/Triage") {}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const snoozes = yield* Snoozes;
  const inboxStart = yield* InboxStart;
  const settles = yield* Settles;
  const startsAt = Effect.map(inboxStart.state, (state) => state.startsAt);
  const withStore = Effect.provideService(MailStore.MailStore, store);

  const resolveIn = (scope: ListScope) =>
    Effect.flatMap(snoozes.entries, (entries) => resolveEntries(entries, scope)).pipe(withStore);

  /** Store pages with the flagged, snoozed and returned conversations taken out, filled to the limit. */
  const ordinaryPage = Effect.fn("Triage.ordinaryPage")(function* (
    input: ListConversationsInput,
    skipped: ReadonlySet<ConversationId>,
    options: MailStore.InboxStartOptions,
  ) {
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    const kept: Array<ConversationSummary> = [];
    let cursor = input.cursor;
    let nextCursor: ConversationPage["nextCursor"] = null;
    for (let reads = 0; reads < MAX_PAGE_READS; reads += 1) {
      const page = yield* store.listConversations(
        {
          scope: input.scope,
          limit: limit - kept.length,
          ...(cursor === undefined ? {} : { cursor }),
        },
        options,
      );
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

  /**
   * An inbox's flagged conversations, settled ones too: a flag keeps one in the inbox. `settled`
   * holds those with a flagged message where the inbox's mail goes once settled.
   */
  const flaggedIn = Effect.fn("Triage.flaggedIn")(function* (scope: InboxScope) {
    const inInbox = yield* store.flaggedConversationIds(scope);
    const settled = yield* store.flaggedConversationIds(settledOf(scope));
    return { all: [...new Set([...inInbox, ...settled])], settled: new Set(settled) };
  });

  const inboxPage = Effect.fn("Triage.inboxPage")(function* (
    input: ListConversationsInput,
    scope: InboxScope,
  ) {
    const since = yield* startsAt;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
    const { hidden, returned } = sortEntries(yield* resolveIn(scope), since, nowIso);
    const pins = yield* flaggedIn(scope);
    const flaggedIds = pins.all.filter((conversationId) => !hidden.has(conversationId));
    const skipped = new Set([
      ...hidden,
      ...flaggedIds,
      ...returned.map((row) => row.conversationId),
    ]);
    const ordinary = yield* ordinaryPage(
      input,
      skipped,
      since === null ? {} : { receivedSince: since },
    );
    if (input.cursor !== undefined) return ordinary;
    const inInbox = yield* store.conversationsByIds(scope, flaggedIds);
    const settled = yield* store.conversationsByIds(
      settledOf(scope),
      flaggedIds.filter((conversationId) => pins.settled.has(conversationId)),
    );
    const settledById = new Map(settled.map((row) => [row.conversationId, row]));
    const pinned = inInbox.flatMap((row) => {
      const settledRow = settledById.get(row.conversationId);
      settledById.delete(row.conversationId);
      const inboxIds = new Set(row.members.map((member) => member.id));
      const settledFlags = (settledRow?.members ?? []).filter(
        (member) => member.isFlagged && !inboxIds.has(member.id),
      );
      if (settledFlags.length === 0) return row.isFlagged ? [row] : [];
      return [
        {
          ...row,
          isFlagged: true,
          messageCount: row.messageCount + settledFlags.length,
          unreadCount: row.unreadCount + settledFlags.filter((member) => !member.isRead).length,
          members: [...row.members, ...settledFlags],
        },
      ];
    });
    const marks = new Map(returned.map((row) => [row.conversationId, row.snooze]));
    const flagged = [...pinned, ...settledById.values()].map((row) => {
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

  const snoozedInUnifiedInbox = Effect.all([resolveIn(UNIFIED_INBOX), startsAt]).pipe(
    Effect.map(([resolved, since]): SnoozedConversations => {
      const conversations = new Map<ConversationId, ConversationSummary>();
      const returned = new Set<ConversationId>();
      let nextWake = Infinity;
      for (const { entry, rows } of resolved) {
        for (const row of rows) {
          if (wokeBelowStart(entry, row, since)) {
            returned.add(row.conversationId);
            continue;
          }
          if (hasNewMail(entry, row)) continue;
          if (entry.state !== "snoozed") {
            returned.add(row.conversationId);
            continue;
          }
          conversations.set(row.conversationId, row);
          nextWake = Math.min(nextWake, Date.parse(entry.wakeAt));
        }
      }
      return { conversations: [...conversations.values()], nextWake, returned: [...returned] };
    }),
    Effect.catchTags({
      AccountNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
      MailboxNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
      InvalidCursorError: () => Effect.succeed(NOTHING_SNOOZED),
    }),
  );

  /**
   * The unified inbox's conversations when it starts at `since`: those with inbox mail since then,
   * the flagged ones and those back from a snooze, without the snoozed ones. Read from the date
   * and flag indexes and the snooze book, never by walking the whole inbox.
   */
  const visibleSince = Effect.fn("Triage.visibleSince")(function* (
    since: string,
    snoozed: SnoozedConversations,
  ) {
    const recent = yield* store.inboxConversationIdsSince(since);
    const flagged = yield* flaggedIn(UNIFIED_INBOX).pipe(
      Effect.map((pins) => pins.all),
      Effect.catchTags({
        AccountNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
        MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
        InvalidCursorError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
      }),
    );
    const visible = new Set<ConversationId>([...recent, ...flagged, ...snoozed.returned]);
    for (const row of snoozed.conversations) visible.delete(row.conversationId);
    return visible;
  });

  return Triage.of({
    listConversations: Effect.fn("Triage.listConversations")(function* (input) {
      const scope = input.scope;
      if (scope._tag === "snoozed") return yield* snoozedPage(input, scope.accountId);
      const inbox = inboxScopeOf(scope);
      if (inbox !== null) return yield* inboxPage(input, inbox);
      const since = yield* startsAt;
      const isSettled = scope._tag === "place" && scope.role === "archive";
      if (!isSettled) return yield* store.listConversations(input);
      const page = Effect.gen(function* () {
        const entries = yield* settles.entries;
        if (since === null) return yield* settledPage(input, {}, entries);
        const snoozed = yield* snoozedInUnifiedInbox;
        const shown = yield* visibleSince(since, snoozed);
        const settledExcluding = [
          ...shown,
          ...snoozed.conversations.map((row) => row.conversationId),
        ];
        return yield* settledPage(input, { settledBefore: since, settledExcluding }, entries);
      });
      return yield* store.snapshot(page.pipe(withStore));
    }),
    countScopes: Effect.gen(function* () {
      const counts = yield* store.countScopes;
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      const inbox =
        since === null
          ? Math.max(0, (yield* store.countInboxConversations) - snoozed.conversations.length)
          : (yield* visibleSince(since, snoozed)).size;
      const nextWakeAt = Number.isFinite(snoozed.nextWake)
        ? DateTime.formatIso(DateTime.makeUnsafe(snoozed.nextWake))
        : null;
      return { ...counts, inbox, snoozed: snoozed.conversations.length, nextWakeAt };
    }).pipe(Effect.withSpan("Triage.countScopes")),
    countInboxUnread: Effect.gen(function* () {
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      if (since === null) {
        const count = yield* store.countInboxUnread;
        const unreadSnoozed = snoozed.conversations.filter((row) => row.unreadCount > 0).length;
        return { conversations: Math.max(0, count.conversations - unreadSnoozed) };
      }
      const visible = yield* visibleSince(since, snoozed);
      const unread = yield* store.inboxUnreadAmong([...visible]);
      return { conversations: unread.length };
    }).pipe(Effect.withSpan("Triage.countInboxUnread")),
    allInboxConversations: store.countInboxConversations,
  });
});

export const layer = Layer.effect(Triage, make);
