import {
  DEFAULT_PAGE_SIZE,
  type AccountId,
  type ConversationId,
  type ConversationPage,
  type ConversationSummary,
  type InboxUnreadCount,
  type ListConversationsInput,
  type ListScope,
  type MailStoreUnavailableError,
  type ScopeCounts,
  type SnoozeMark,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { listOf, mailPlaceOf, placementOf } from "@maildust/shared/placement";
import { inboxSortTime, isBack, markOf } from "@maildust/shared/threadStatus";

import { settledPage } from "../settle/settledPage.ts";
import { Settles } from "../settle/Settles.ts";
import * as MailStore from "../store/MailStore.ts";
import { type ResolvedEntry, resolveEntries } from "./snoozeRows.ts";
import { InboxStart } from "../inboxStart/InboxStart.ts";
import { type SnoozeEntry, Snoozes, afterMail, hasNewMail } from "./Snoozes.ts";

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

/** Where an inbox's flagged mail is read from: every mailbox of its accounts but Trash, Junk and Drafts. */
function flaggedOf(scope: InboxScope): ListScope {
  if (scope._tag === "unifiedInbox" || scope.accountId === undefined) return { _tag: "flagged" };
  return { _tag: "flagged", accountId: scope.accountId };
}

/** The row with the flagged messages of `flags` it does not already show. */
function withFlagsFrom(
  row: ConversationSummary,
  flags: ConversationSummary | undefined,
): ConversationSummary {
  const shownIds = new Set(row.members.map((member) => member.id));
  const extra = (flags?.members ?? []).filter(
    (member) => member.isFlagged && !shownIds.has(member.id),
  );
  if (extra.length === 0) return row;
  return {
    ...row,
    isFlagged: true,
    hasAttachments: row.hasAttachments || (flags?.hasAttachments ?? false),
    messageCount: row.messageCount + extra.length,
    unreadCount: row.unreadCount + extra.filter((member) => !member.isRead).length,
    members: [...row.members, ...extra],
  };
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

function newestFirst(left: ConversationSummary, right: ConversationSummary): number {
  return inboxSortTime(right) - inboxSortTime(left);
}

/**
 * The entry as a read shows it, once what the row's mail did is applied. A thread already back
 * keeps its saved time until reconcile saves a late reply's lift, so no read sorts it later than
 * the record will.
 */
function asRead(
  entry: SnoozeEntry,
  row: ConversationSummary,
  startsAt: string | null,
  nowIso: string,
): SnoozeEntry | null {
  const at = isBack(entry.state) ? entry.wakeAt : nowIso;
  return afterMail(entry, [row], startsAt, at);
}

/** Whether an inbox row of a snooze record shows under Snoozed, with the record as a read shows it. */
function isShownInSnoozed(
  row: ConversationSummary,
  held: SnoozeEntry,
  startsAt: string | null,
): boolean {
  const mail = mailPlaceOf(
    { inboxNewestAt: Date.parse(row.latest.receivedAt), archived: false },
    startsAt === null ? null : Date.parse(startsAt),
  );
  return listOf(placementOf({ mail, state: held.state, flagged: row.isFlagged })) === "snoozed";
}

/**
 * Whether an inbox row with no snooze record shows among the inbox's recent conversations rather
 * than its flagged ones. The store only reads inbox mail since the inbox starts.
 */
function isRecent(row: ConversationSummary): boolean {
  return placementOf({ mail: "recentInbox", state: "none", flagged: row.isFlagged }) === "recent";
}

/** The unread conversations the inbox shows, counted once each across every account and in each. */
function unreadByAccount(unread: ReadonlyArray<MailStore.UnreadInInbox>): InboxUnreadCount {
  const accounts: Record<AccountId, number> = {};
  for (const { accountId } of unread) accounts[accountId] = (accounts[accountId] ?? 0) + 1;
  const conversations = new Set(unread.map((found) => found.conversationId)).size;
  return { conversations, accounts };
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
      const held = asRead(entry, row, startsAt, nowIso);
      if (held === null) continue;
      if (isShownInSnoozed(row, held, startsAt)) hidden.add(row.conversationId);
      else returned.push({ ...row, snooze: markOf(held) });
    }
  }
  return { hidden, returned };
}

/**
 * The status each of these conversations has in the inbox, for lists that show them elsewhere:
 * held back or back from a snooze, unless new mail made it ordinary.
 */
function marksOf(
  resolved: ReadonlyArray<ResolvedEntry>,
  startsAt: string | null,
  nowIso: string,
): ReadonlyMap<ConversationId, SnoozeMark> {
  const marks = new Map<ConversationId, SnoozeMark>();
  for (const { entry, rows } of resolved) {
    for (const row of rows) {
      const held = asRead(entry, row, startsAt, nowIso);
      if (held === null || marks.has(row.conversationId)) continue;
      marks.set(row.conversationId, markOf(held));
    }
  }
  return marks;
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
    readonly searchConversations: MailStore.MailStore["Service"]["searchConversations"];
    readonly countScopes: Effect.Effect<ScopeCounts, MailStoreUnavailableError>;
    readonly countInboxUnread: Effect.Effect<InboxUnreadCount, MailStoreUnavailableError>;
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

  /**
   * A page outside the inbox with each conversation's snooze status, so a returned one there
   * loses its mark when opened and a snoozed one offers Back to inbox. A row gets it only when it
   * shows one of the conversation's inbox messages, so it can be snoozed and its commands reach
   * that snooze. Only the book's records for conversations on the page are read as inbox rows.
   */
  const withMarks = Effect.fn("Triage.withMarks")(function* (page: ConversationPage) {
    const entries = yield* snoozes.entries;
    if (entries.length === 0 || page.conversations.length === 0) return page;
    const onPage = new Set(page.conversations.map((row) => row.conversationId));
    const groups = yield* store.conversationIdsForKeys(entries.map((entry) => entry.keys));
    const listed = entries.filter((_entry, index) =>
      (groups[index] ?? []).some((conversationId) => onPage.has(conversationId)),
    );
    if (listed.length === 0) return page;
    const resolved = yield* resolveEntries(listed, UNIFIED_INBOX).pipe(
      withStore,
      Effect.catchTags({
        AccountNotFoundError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
        MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
        InvalidCursorError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
      }),
    );
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
    const marks = marksOf(resolved, yield* startsAt, nowIso);
    if (marks.size === 0) return page;
    const inboxMessages = new Set(
      resolved.flatMap(({ rows }) => rows.flatMap((row) => row.members.map((member) => member.id))),
    );
    const conversations = page.conversations.map((row) => {
      const mark = marks.get(row.conversationId);
      if (mark === undefined) return row;
      if (!row.members.some((member) => inboxMessages.has(member.id))) return row;
      return { ...row, snooze: mark };
    });
    return { ...page, conversations };
  });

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
        if (!isRecent(row) || skipped.has(row.conversationId)) continue;
        kept.push(row);
      }
      nextCursor = page.nextCursor;
      if (nextCursor === null || kept.length >= limit) break;
      cursor = nextCursor;
    }
    return { conversations: kept, nextCursor };
  });

  /** An inbox's flagged conversations: a flagged message anywhere in its accounts keeps one there. */
  const flaggedIn = Effect.fn("Triage.flaggedIn")(function* (scope: InboxScope) {
    return yield* store.flaggedConversationIds(flaggedOf(scope));
  });

  /**
   * These flagged conversations as the inbox's Flagged group shows them: their inbox messages with
   * their flagged messages elsewhere, or the whole settled conversation when none of it is in the
   * inbox, or only their flagged messages when it is neither.
   */
  const flaggedRows = Effect.fn("Triage.flaggedRows")(function* (
    scope: InboxScope,
    flaggedIds: ReadonlyArray<ConversationId>,
  ) {
    const inInbox = yield* store.conversationsByIds(scope, flaggedIds);
    const withInboxMail = new Set(inInbox.map((row) => row.conversationId));
    const settled = yield* store.conversationsByIds(
      settledOf(scope),
      flaggedIds.filter((conversationId) => !withInboxMail.has(conversationId)),
    );
    const flags = yield* store.conversationsByIds(flaggedOf(scope), flaggedIds);
    const flagsById = new Map(flags.map((row) => [row.conversationId, row]));
    const shown = [...inInbox, ...settled];
    const shownIds = new Set(shown.map((row) => row.conversationId));
    const flagsOnly = flags.filter((row) => !shownIds.has(row.conversationId));
    return [
      ...shown.map((row) => withFlagsFrom(row, flagsById.get(row.conversationId))),
      ...flagsOnly,
    ].filter((row) => row.isFlagged);
  });

  /**
   * Whether a conversation back from a snooze shows on this page of the inbox: its time falls
   * between where the page's cursor and the next page's cursor go on, so each shows on one page.
   */
  const fallsOnPage = (
    row: ConversationSummary,
    input: ListConversationsInput,
    ordinary: ConversationPage,
  ): boolean => {
    const at = inboxSortTime(row);
    const before = input.cursor === undefined ? null : store.cursorTime(input.cursor);
    const after = ordinary.nextCursor === null ? null : store.cursorTime(ordinary.nextCursor);
    if (before !== null && at >= before) return false;
    return after === null || at >= after;
  };

  const inboxPage = Effect.fn("Triage.inboxPage")(function* (
    input: ListConversationsInput,
    scope: InboxScope,
  ) {
    const since = yield* startsAt;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
    const { hidden, returned } = sortEntries(yield* resolveIn(scope), since, nowIso);
    const flaggedIds = (yield* flaggedIn(scope)).filter(
      (conversationId) => !hidden.has(conversationId),
    );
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
    const back = returned.filter((row) => fallsOnPage(row, input, ordinary));
    if (input.cursor !== undefined) {
      const pinnedIds = new Set(flaggedIds);
      const backHere = back.filter((row) => !pinnedIds.has(row.conversationId));
      return {
        ...ordinary,
        conversations: [...backHere, ...ordinary.conversations].sort(newestFirst),
      };
    }
    const shown = yield* flaggedRows(scope, flaggedIds);
    const marks = new Map(returned.map((row) => [row.conversationId, row.snooze]));
    const flagged = shown.map((row) => {
      const mark = marks.get(row.conversationId);
      return mark === undefined ? row : { ...row, snooze: mark };
    });
    const flaggedSet = new Set(flagged.map((row) => row.conversationId));
    const rest = [
      ...back.filter((row) => !flaggedSet.has(row.conversationId)),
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
    const since = yield* startsAt;
    const seen = new Set<ConversationId>();
    const rows: Array<ConversationSummary> = [];
    for (const { entry, rows: found } of resolved) {
      for (const row of found) {
        if (!isShownInSnoozed(row, entry, since)) continue;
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

  const snoozedInUnifiedInbox = Effect.all([
    resolveIn(UNIFIED_INBOX),
    startsAt,
    Clock.currentTimeMillis,
  ]).pipe(
    Effect.map(([resolved, since, nowMillis]): SnoozedConversations => {
      const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMillis));
      const conversations = new Map<ConversationId, ConversationSummary>();
      const returned = new Set<ConversationId>();
      let nextWake = Infinity;
      for (const { entry, rows } of resolved) {
        for (const row of rows) {
          const held = asRead(entry, row, since, nowIso);
          if (held === null) continue;
          if (!isShownInSnoozed(row, held, since)) {
            returned.add(row.conversationId);
            continue;
          }
          conversations.set(row.conversationId, row);
          nextWake = Math.min(nextWake, Date.parse(held.wakeAt));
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

  /**
   * The unified inbox's flagged conversations with no inbox mail, which only their flag keeps in
   * the inbox, so a count read from the inboxes' mail misses them.
   */
  const flaggedOutsideInboxes = flaggedIn(UNIFIED_INBOX).pipe(
    Effect.flatMap((flagged) =>
      store.conversationsByIds(UNIFIED_INBOX, flagged).pipe(
        Effect.map((inInbox) => {
          const withInboxMail = new Set(inInbox.map((row) => row.conversationId));
          return flagged.filter((conversationId) => !withInboxMail.has(conversationId));
        }),
      ),
    ),
    Effect.catchTags({
      AccountNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
      MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
      InvalidCursorError: () => Effect.succeed<ReadonlyArray<ConversationId>>([]),
    }),
  );

  /**
   * The unified inbox's flagged conversations that show as unread with no unread inbox mail: their
   * unread mail is a flagged message where settled mail goes, or settled mail when none is in the
   * inbox.
   */
  const unreadFlaggedOutsideInboxes = Effect.fn("Triage.unreadFlaggedOutsideInboxes")(
    function* (hidden: ReadonlySet<ConversationId>) {
      const flaggedIds = (yield* flaggedIn(UNIFIED_INBOX)).filter(
        (conversationId) => !hidden.has(conversationId),
      );
      const rows = yield* flaggedRows(UNIFIED_INBOX, flaggedIds);
      const unread = rows.filter((row) => row.unreadCount > 0);
      const inInbox = yield* store.inboxUnreadAmong(unread.map((row) => row.conversationId));
      const unreadInInbox = new Set(inInbox.map((found) => found.conversationId));
      return unread
        .filter((row) => !unreadInInbox.has(row.conversationId))
        .map((row) => ({ conversationId: row.conversationId, accountId: row.latest.accountId }));
    },
    Effect.catchTags({
      AccountNotFoundError: () => Effect.succeed<ReadonlyArray<MailStore.UnreadInInbox>>([]),
      MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<MailStore.UnreadInInbox>>([]),
      InvalidCursorError: () => Effect.succeed<ReadonlyArray<MailStore.UnreadInInbox>>([]),
    }),
  );

  return Triage.of({
    listConversations: Effect.fn("Triage.listConversations")(function* (input) {
      const scope = input.scope;
      if (scope._tag === "snoozed") return yield* snoozedPage(input, scope.accountId);
      const inbox = inboxScopeOf(scope);
      if (inbox !== null) return yield* inboxPage(input, inbox);
      const since = yield* startsAt;
      const isSettled = scope._tag === "place" && scope.role === "archive";
      if (!isSettled) return yield* withMarks(yield* store.listConversations(input));
      const page = Effect.gen(function* () {
        const entries = yield* settles.entries;
        if (since === null) {
          const flagged = yield* flaggedIn(UNIFIED_INBOX);
          return yield* settledPage(
            input,
            { settledExcluding: flagged, settledWithoutInbox: true },
            entries,
          );
        }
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
    searchConversations: Effect.fn("Triage.searchConversations")(function* (input) {
      return yield* withMarks(yield* store.searchConversations(input));
    }),
    countScopes: Effect.gen(function* () {
      const counts = yield* store.countScopes;
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      const inbox =
        since === null
          ? Math.max(0, (yield* store.countInboxConversations) - snoozed.conversations.length) +
            (yield* flaggedOutsideInboxes).length
          : (yield* visibleSince(since, snoozed)).size;
      const nextWakeAt = Number.isFinite(snoozed.nextWake)
        ? DateTime.formatIso(DateTime.makeUnsafe(snoozed.nextWake))
        : null;
      return { ...counts, inbox, snoozed: snoozed.conversations.length, nextWakeAt };
    }).pipe(Effect.withSpan("Triage.countScopes")),
    countInboxUnread: Effect.gen(function* () {
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      const hidden = new Set(snoozed.conversations.map((row) => row.conversationId));
      const flaggedElsewhere = yield* unreadFlaggedOutsideInboxes(hidden);
      let inInbox: ReadonlyArray<MailStore.UnreadInInbox>;
      if (since === null) {
        inInbox = yield* store.inboxUnread;
      } else {
        const visible = yield* visibleSince(since, snoozed);
        inInbox = yield* store.inboxUnreadAmong([...visible]);
      }
      const shown = inInbox.filter((unread) => !hidden.has(unread.conversationId));
      return unreadByAccount([...shown, ...flaggedElsewhere]);
    }).pipe(Effect.withSpan("Triage.countInboxUnread")),
    allInboxConversations: store.countInboxConversations,
  });
});

export const layer = Layer.effect(Triage, make);
