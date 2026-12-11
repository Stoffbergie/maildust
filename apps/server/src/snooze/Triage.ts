import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type AccountId,
  type ConversationId,
  type ConversationPage,
  type ConversationSummary,
  type InboxUnreadCount,
  type IsoDateTime,
  type ListConversationsInput,
  type ListScope,
  type MailStoreUnavailableError,
  type ScopeCounts,
  type SearchConversationsInput,
  type SnoozeMark,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type PlacementList,
  inboxPlacementOf,
  listOf,
  mailPlaceOf,
  placementOf,
} from "@maildust/shared/placement";
import { inboxSortTime, isBack, markOf } from "@maildust/shared/threadStatus";

import { ActionsInFlight } from "../settle/ActionsInFlight.ts";
import { settledPage } from "../settle/settledPage.ts";
import { Settles } from "../settle/Settles.ts";
import * as MailStore from "../store/MailStore.ts";
import { type ResolvedEntry, resolveEntries } from "./snoozeRows.ts";
import { InboxStart } from "../inboxStart/InboxStart.ts";
import { type SnoozeEntry, Snoozes, afterMail, hasNewMail } from "./Snoozes.ts";

interface SnoozedConversations {
  readonly conversations: ReadonlyArray<ConversationSummary>;
  readonly inInboxHidden: number;
  readonly nextWake: number;
  /** Conversations back from a snooze and still marked. */
  readonly returned: ReadonlyArray<ConversationId>;
  /** Returned follow-up conversations with no inbox message, counted in Inbox on top of inbox mail. */
  readonly returnedOutsideInbox: ReadonlyArray<ConversationId>;
}

const NOTHING_SNOOZED: SnoozedConversations = {
  conversations: [],
  inInboxHidden: 0,
  nextWake: Infinity,
  returned: [],
  returnedOutsideInbox: [],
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

function laterIso(
  left: IsoDateTime | null,
  right: IsoDateTime | undefined,
): IsoDateTime | undefined {
  if (left === null) return right;
  if (right === undefined) return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

/** What an inbox holds apart from its mail: where it starts, its snoozes and its flags. */
interface InboxHolds {
  readonly startsAtMs: number | null;
  readonly hidden: ReadonlySet<ConversationId>;
  readonly returned: ReadonlySet<ConversationId>;
  readonly flagged: ReadonlySet<ConversationId>;
}

/** The list a search narrowed to this scope keeps to, and the inbox that list belongs to. */
function searchedList(
  scope: ListScope | undefined,
): { readonly list: PlacementList; readonly inbox: InboxScope } | null {
  if (scope === undefined) return null;
  const inbox = inboxScopeOf(scope);
  if (inbox !== null) return { list: "inbox", inbox };
  const isSettled = scope._tag === "place" && scope.role === "archive";
  if (scope._tag !== "snoozed" && !isSettled) return null;
  const owner = inboxScopeOf(inboxOfSnoozed(scope.accountId)) ?? UNIFIED_INBOX;
  return { list: isSettled ? "settled" : "snoozed", inbox: owner };
}

function accountOf(scope: InboxScope): AccountId | undefined {
  return scope._tag === "unifiedInbox" ? undefined : scope.accountId;
}

/** Whether this unread inbox mail is in one of the inbox's accounts. */
function isOfInbox(scope: InboxScope, unread: MailStore.UnreadInInbox): boolean {
  const accountId = accountOf(scope);
  return accountId === undefined || unread.accountId === accountId;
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
  fromInbox: boolean,
): boolean {
  if (held.reason._tag === "noReply" && !fromInbox) return held.state === "snoozed";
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
  for (const { entry, rows, fromInbox } of resolved) {
    for (const row of rows) {
      const held =
        entry.reason._tag === "noReply" && !fromInbox
          ? entry
          : asRead(entry, row, startsAt, nowIso);
      if (held === null) continue;
      if (isShownInSnoozed(row, held, startsAt, fromInbox)) hidden.add(row.conversationId);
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
  for (const { entry, rows, fromInbox } of resolved) {
    for (const row of rows) {
      const held =
        entry.reason._tag === "noReply" && !fromInbox
          ? entry
          : asRead(entry, row, startsAt, nowIso);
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
    readonly searchConversations: (
      input: SearchConversationsInput,
    ) => Effect.Effect<ConversationPage, MailStore.ListError>;
    readonly countScopes: Effect.Effect<ScopeCounts, MailStoreUnavailableError>;
    readonly countInboxUnread: Effect.Effect<InboxUnreadCount, MailStoreUnavailableError>;
    /** How many conversations the server's inboxes hold, older mail included. */
    readonly allInboxConversations: Effect.Effect<number, MailStoreUnavailableError>;
    /** What one account's inbox shows: its conversations, the unread and flagged ones, and those snoozed. */
    readonly countAccount: (accountId: AccountId) => Effect.Effect<
      {
        readonly inbox: number;
        readonly unread: number;
        readonly flagged: number;
        readonly snoozed: number;
      },
      MailStore.ListError
    >;
    /** Current snooze marks for these conversations, using the same rules as list. */
    readonly snoozeMarksFor: (
      conversationIds: ReadonlyArray<ConversationId>,
    ) => Effect.Effect<ReadonlyMap<ConversationId, SnoozeMark>, MailStoreUnavailableError>;
  }
>()("@maildust/server/snooze/Triage") {}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const snoozes = yield* Snoozes;
  const inboxStart = yield* InboxStart;
  const settles = yield* Settles;
  const inFlight = yield* ActionsInFlight;
  const startsAt = Effect.map(inboxStart.state, (state) => state.startsAt);
  const withStore = Effect.provideService(MailStore.MailStore, store);

  const resolveIn = (scope: ListScope) =>
    Effect.flatMap(snoozes.entries, (entries) => resolveEntries(entries, scope)).pipe(withStore);

  const resolveMarksFor = Effect.fn("Triage.resolveMarksFor")(function* (
    conversationIds: ReadonlyArray<ConversationId>,
  ) {
    const empty = {
      marks: new Map<ConversationId, SnoozeMark>() as ReadonlyMap<ConversationId, SnoozeMark>,
      resolved: [] as ReadonlyArray<ResolvedEntry>,
    };
    const entries = yield* snoozes.entries;
    if (entries.length === 0 || conversationIds.length === 0) return empty;
    const onPage = new Set(conversationIds);
    const groups = yield* store.conversationIdsForKeys(entries.map((entry) => entry.keys));
    const listed = entries.filter((_entry, index) =>
      (groups[index] ?? []).some((conversationId) => onPage.has(conversationId)),
    );
    if (listed.length === 0) return empty;
    const resolved = yield* resolveEntries(listed, UNIFIED_INBOX).pipe(
      withStore,
      Effect.catchTags({
        AccountNotFoundError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
        MailboxNotFoundError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
        InvalidCursorError: () => Effect.succeed<ReadonlyArray<ResolvedEntry>>([]),
      }),
    );
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
    return { marks: marksOf(resolved, yield* startsAt, nowIso), resolved };
  });

  /**
   * A page outside the inbox with each conversation's snooze status, so a returned one there
   * loses its mark when opened and a snoozed one offers Back to inbox. A row gets it only when it
   * shows one of the conversation's inbox messages, so it can be snoozed and its commands reach
   * that snooze. Only the book's records for conversations on the page are read as inbox rows.
   */
  const withMarks = Effect.fn("Triage.withMarks")(function* (page: ConversationPage) {
    if (page.conversations.length === 0) return page;
    const { marks, resolved } = yield* resolveMarksFor(
      page.conversations.map((row) => row.conversationId),
    );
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
    if (flaggedIds.length === 0) return [];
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
    ].filter((row) => inboxPlacementOf(row) === "flagged");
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
    options: MailStore.InboxStartOptions = {},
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
    const effectiveSince = laterIso(since, options.receivedSince);
    const ordinaryOptions: MailStore.InboxStartOptions = {
      ...(effectiveSince === undefined ? {} : { receivedSince: effectiveSince }),
      ...(options.receivedBefore === undefined ? {} : { receivedBefore: options.receivedBefore }),
      ...(options.unreadOnly === true ? { unreadOnly: true } : {}),
    };
    const ordinary = yield* ordinaryPage(input, skipped, ordinaryOptions);
    const back = returned.filter(
      (row) => fallsOnPage(row, input, ordinary) && MailStore.matchesListFilter(row, options),
    );
    if (input.cursor !== undefined) {
      const pinnedIds = new Set(flaggedIds);
      const backHere = back.filter((row) => !pinnedIds.has(row.conversationId));
      return {
        ...ordinary,
        conversations: [...backHere, ...ordinary.conversations].sort(newestFirst),
      };
    }
    const shown = (yield* flaggedRows(scope, flaggedIds)).filter((row) =>
      MailStore.matchesListFilter(row, options),
    );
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
    options: MailStore.InboxStartOptions = {},
  ) {
    if (input.cursor !== undefined) return { conversations: [], nextCursor: null };
    const scope = inboxOfSnoozed(accountId);
    const resolved = yield* resolveIn(scope);
    const since = yield* startsAt;
    const seen = new Set<ConversationId>();
    const rows: Array<ConversationSummary> = [];
    for (const { entry, rows: found, fromInbox } of resolved) {
      for (const row of found) {
        if (!isShownInSnoozed(row, entry, since, fromInbox)) continue;
        if (fromInbox && hasNewMail(entry, row)) continue;
        if (seen.has(row.conversationId)) continue;
        if (!MailStore.matchesListFilter(row, options)) continue;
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

  /** An inbox's snoozed conversations, the soonest wake among them, and those back from a snooze. */
  const snoozedIn = (scope: InboxScope) =>
    Effect.all([resolveIn(scope), startsAt, Clock.currentTimeMillis]).pipe(
      Effect.map(([resolved, since, nowMillis]): SnoozedConversations => {
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMillis));
        const conversations = new Map<ConversationId, ConversationSummary>();
        const inInboxHidden = new Set<ConversationId>();
        const returned = new Set<ConversationId>();
        const returnedOutsideInbox = new Set<ConversationId>();
        let nextWake = Infinity;
        for (const { entry, rows, fromInbox } of resolved) {
          for (const row of rows) {
            const held =
              entry.reason._tag === "noReply" && !fromInbox
                ? entry
                : asRead(entry, row, since, nowIso);
            if (held === null) continue;
            if (!isShownInSnoozed(row, held, since, fromInbox)) {
              returned.add(row.conversationId);
              if (!fromInbox) returnedOutsideInbox.add(row.conversationId);
              continue;
            }
            conversations.set(row.conversationId, row);
            if (fromInbox) inInboxHidden.add(row.conversationId);
            nextWake = Math.min(nextWake, Date.parse(held.wakeAt));
          }
        }
        return {
          conversations: [...conversations.values()],
          inInboxHidden: inInboxHidden.size,
          nextWake,
          returned: [...returned],
          returnedOutsideInbox: [...returnedOutsideInbox],
        };
      }),
      Effect.catchTags({
        AccountNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
        MailboxNotFoundError: () => Effect.succeed(NOTHING_SNOOZED),
        InvalidCursorError: () => Effect.succeed(NOTHING_SNOOZED),
      }),
    );
  const snoozedInUnifiedInbox = snoozedIn(UNIFIED_INBOX);

  /**
   * An inbox's conversations when it starts at `since`: those with inbox mail since then, the
   * flagged ones and those back from a snooze, without the snoozed ones. Read from the date and
   * flag indexes and the snooze book, never by walking the whole inbox.
   */
  const visibleSince = Effect.fn("Triage.visibleSince")(function* (
    scope: InboxScope,
    since: string,
    snoozed: SnoozedConversations,
  ) {
    const recent = yield* store.inboxConversationIdsSince(since, accountOf(scope));
    const flagged = yield* flaggedIn(scope).pipe(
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
   * An inbox's flagged conversations with no inbox mail, which only their flag keeps in the inbox,
   * so a count read from the inboxes' mail misses them.
   */
  const flaggedOutsideInboxes = (scope: InboxScope) =>
    flaggedIn(scope).pipe(
      Effect.flatMap((flagged) =>
        store.conversationsByIds(scope, flagged).pipe(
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
    function* (scope: InboxScope, hidden: ReadonlySet<ConversationId>) {
      const flaggedIds = (yield* flaggedIn(scope)).filter(
        (conversationId) => !hidden.has(conversationId),
      );
      const rows = yield* flaggedRows(scope, flaggedIds);
      const unread = rows.filter((row) => row.unreadCount > 0);
      const inInbox = yield* store.inboxUnreadAmong(unread.map((row) => row.conversationId));
      const unreadInInbox = new Set(
        inInbox.filter((found) => isOfInbox(scope, found)).map((found) => found.conversationId),
      );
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

  /**
   * Leaves out the conversations whose unread inbox mail actions still on their way to Mail all
   * take away. A flagged conversation stays until Mail is done, as its flag can keep it unread.
   */
  const withoutActionsInFlight = Effect.fn("Triage.withoutActionsInFlight")(
    function* (scope: InboxScope, unread: ReadonlyArray<MailStore.UnreadInInbox>) {
      const actions = yield* inFlight.running;
      if (actions.length === 0) return unread;
      const touched = [...new Set(unread.map((found) => found.conversationId))].filter(
        (conversationId) => actions.some((action) => action.conversationIds.has(conversationId)),
      );
      if (touched.length === 0) return unread;
      const flagged = new Set(yield* flaggedIn(scope));
      const unflagged = touched.filter((conversationId) => !flagged.has(conversationId));
      if (unflagged.length === 0) return unread;
      const rows = yield* store.conversationsByIds(scope, unflagged);
      const gone = new Set<ConversationId>();
      for (const row of rows) {
        const unreadMembers = row.members.filter((member) => !member.isRead);
        if (unreadMembers.length < row.unreadCount) continue;
        const allActedOn = unreadMembers.every((member) =>
          actions.some((action) => action.messageIds.has(member.id)),
        );
        if (allActedOn) gone.add(row.conversationId);
      }
      return unread.filter((found) => !gone.has(found.conversationId));
    },
    (effect, _scope, unread) =>
      effect.pipe(
        Effect.catchTags({
          AccountNotFoundError: () => Effect.succeed(unread),
          MailboxNotFoundError: () => Effect.succeed(unread),
          InvalidCursorError: () => Effect.succeed(unread),
        }),
      ),
  );

  /**
   * The unread conversations an inbox shows, once per account whose mail makes one unread: unread
   * inbox mail, or a flagged row's unread mail elsewhere.
   */
  const unreadIn = Effect.fn("Triage.unreadIn")(function* (
    scope: InboxScope,
    since: string | null,
    snoozed: SnoozedConversations,
  ) {
    const hidden = new Set(snoozed.conversations.map((row) => row.conversationId));
    const flaggedElsewhere = yield* unreadFlaggedOutsideInboxes(scope, hidden);
    let inInbox: ReadonlyArray<MailStore.UnreadInInbox>;
    if (since === null) {
      inInbox = yield* store.inboxUnread;
    } else {
      const visible = yield* visibleSince(scope, since, snoozed);
      inInbox = yield* store.inboxUnreadAmong([...visible]);
    }
    const shown = inInbox.filter(
      (unread) => !hidden.has(unread.conversationId) && isOfInbox(scope, unread),
    );
    return [...(yield* withoutActionsInFlight(scope, shown)), ...flaggedElsewhere];
  });

  /** How many conversations an inbox shows, each once, without walking it. */
  const inboxCount = Effect.fn("Triage.inboxCount")(function* (
    scope: InboxScope,
    since: string | null,
    snoozed: SnoozedConversations,
  ) {
    if (since !== null) return (yield* visibleSince(scope, since, snoozed)).size;
    const withInboxMail = yield* store.countInboxConversations(accountOf(scope));
    const snoozedIds = new Set(snoozed.conversations.map((row) => row.conversationId));
    const flaggedOnly = (yield* flaggedOutsideInboxes(scope)).filter(
      (conversationId) => !snoozedIds.has(conversationId),
    );
    const outsideInbox = new Set([...flaggedOnly, ...snoozed.returnedOutsideInbox]);
    return Math.max(0, withInboxMail - snoozed.inInboxHidden) + outsideInbox.size;
  });

  /**
   * The list each of these conversations shows in, worked out from the same facts the lists use:
   * its newest inbox message, whether it has archived mail, its snooze and its flag.
   */
  const listsOf = Effect.fn("Triage.listsOf")(function* (
    inbox: InboxScope,
    held: InboxHolds,
    conversationIds: ReadonlyArray<ConversationId>,
  ) {
    const { startsAtMs, hidden, returned, flagged } = held;
    const inInbox = yield* store.conversationsByIds(inbox, conversationIds);
    const newestInbox = new Map(
      inInbox.map((row) => [row.conversationId, Date.parse(row.latest.receivedAt)]),
    );
    const archived = yield* store.conversationsByIds(settledOf(inbox), conversationIds);
    const archivedIds = new Set(archived.map((row) => row.conversationId));
    return new Map(
      conversationIds.map((conversationId): [ConversationId, PlacementList | null] => {
        if (hidden.has(conversationId)) return [conversationId, "snoozed"];
        const mail = mailPlaceOf(
          {
            inboxNewestAt: newestInbox.get(conversationId) ?? null,
            archived: archivedIds.has(conversationId),
          },
          startsAtMs,
        );
        const state = returned.has(conversationId) ? "returned" : "none";
        const placement = placementOf({ mail, state, flagged: flagged.has(conversationId) });
        return [conversationId, listOf(placement)];
      }),
    );
  });

  /**
   * A search narrowed to the inbox, Snoozed or Settled, keeping only the conversations that list
   * shows, read on until a page is full. The inbox and Snoozed search inbox mail, and Settled its
   * archive, or every mailbox when the inbox starts somewhere, since older inbox mail is settled.
   * The inbox's first page searches its Flagged group by the messages that group shows, and the
   * rest of its pages leave those conversations out, as the inbox's own pages do.
   */
  const searchInList = Effect.fn("Triage.searchInList")(function* (
    input: SearchConversationsInput,
    searched: { readonly list: PlacementList; readonly inbox: InboxScope },
  ) {
    const { scope, ...unscoped } = input;
    const accountId = accountOf(searched.inbox);
    const filters = accountId === undefined ? input.filters : { ...input.filters, accountId };
    const since = yield* startsAt;
    let searchedScope: ListScope | undefined = searched.inbox;
    if (searched.list === "settled") searchedScope = since === null ? scope : undefined;
    const snoozed = yield* snoozedIn(searched.inbox);
    const held: InboxHolds = {
      startsAtMs: since === null ? null : Date.parse(since),
      hidden: new Set(snoozed.conversations.map((row) => row.conversationId)),
      returned: new Set(snoozed.returned),
      flagged: new Set(yield* flaggedIn(searched.inbox)),
    };
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    const kept: Array<ConversationSummary> = [];
    const pinned = new Set(
      searched.list === "inbox"
        ? [...held.flagged].filter((conversationId) => !held.hidden.has(conversationId))
        : [],
    );
    if (pinned.size > 0 && input.cursor === undefined) {
      const shownRows = yield* flaggedRows(searched.inbox, [...pinned]);
      const shown = shownRows.flatMap((row) => row.members.map((member) => member.id));
      const flaggedPage = yield* store.searchConversations(
        { ...unscoped, ...(filters === undefined ? {} : { filters }), limit: MAX_PAGE_SIZE },
        shown,
      );
      kept.push(...flaggedPage.conversations);
    }
    let cursor = input.cursor;
    let nextCursor: ConversationPage["nextCursor"] = null;
    for (let reads = 0; reads < MAX_PAGE_READS; reads += 1) {
      const page = yield* store.searchConversations({
        ...unscoped,
        ...(searchedScope === undefined ? {} : { scope: searchedScope }),
        ...(filters === undefined ? {} : { filters }),
        limit: Math.max(1, limit - kept.length),
        ...(cursor === undefined ? {} : { cursor }),
      });
      const lists = yield* listsOf(
        searched.inbox,
        held,
        page.conversations.map((row) => row.conversationId),
      );
      kept.push(
        ...page.conversations.filter(
          (row) =>
            lists.get(row.conversationId) === searched.list && !pinned.has(row.conversationId),
        ),
      );
      nextCursor = page.nextCursor;
      if (nextCursor === null || kept.length >= limit) break;
      cursor = nextCursor;
    }
    return { conversations: kept, nextCursor };
  });

  return Triage.of({
    listConversations: Effect.fn("Triage.listConversations")(function* (input, options = {}) {
      const scope = input.scope;
      if (scope._tag === "snoozed") return yield* snoozedPage(input, scope.accountId, options);
      const inbox = inboxScopeOf(scope);
      if (inbox !== null) return yield* inboxPage(input, inbox, options);
      const since = yield* startsAt;
      const isSettled = scope._tag === "place" && scope.role === "archive";
      if (!isSettled) return yield* withMarks(yield* store.listConversations(input, options));
      const page = Effect.gen(function* () {
        const entries = yield* settles.entries;
        if (since === null) {
          const flagged = yield* flaggedIn(UNIFIED_INBOX);
          return yield* settledPage(
            input,
            { ...options, settledExcluding: flagged, settledWithoutInbox: true },
            entries,
          );
        }
        const snoozed = yield* snoozedInUnifiedInbox;
        const shown = yield* visibleSince(UNIFIED_INBOX, since, snoozed);
        const settledExcluding = [
          ...shown,
          ...snoozed.conversations.map((row) => row.conversationId),
        ];
        return yield* settledPage(
          input,
          { ...options, settledBefore: since, settledExcluding },
          entries,
        );
      });
      return yield* store.snapshot(page.pipe(withStore));
    }),
    searchConversations: Effect.fn("Triage.searchConversations")(function* (input) {
      const searched = searchedList(input.scope);
      if (searched === null) return yield* withMarks(yield* store.searchConversations(input));
      return yield* withMarks(yield* store.snapshot(searchInList(input, searched)));
    }),
    countScopes: Effect.gen(function* () {
      const counts = yield* store.countScopes;
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      const inbox = yield* inboxCount(UNIFIED_INBOX, since, snoozed);
      const nextWakeAt = Number.isFinite(snoozed.nextWake)
        ? DateTime.formatIso(DateTime.makeUnsafe(snoozed.nextWake))
        : null;
      return { ...counts, inbox, snoozed: snoozed.conversations.length, nextWakeAt };
    }).pipe(Effect.withSpan("Triage.countScopes")),
    countInboxUnread: Effect.gen(function* () {
      const snoozed = yield* snoozedInUnifiedInbox;
      const since = yield* startsAt;
      return unreadByAccount(yield* unreadIn(UNIFIED_INBOX, since, snoozed));
    }).pipe(Effect.withSpan("Triage.countInboxUnread")),
    allInboxConversations: store.countInboxConversations(),
    countAccount: Effect.fn("Triage.countAccount")(function* (accountId) {
      const scope: InboxScope = { _tag: "place", role: "inbox", accountId };
      const since = yield* startsAt;
      const snoozed = yield* snoozedIn(scope);
      const hidden = new Set(snoozed.conversations.map((row) => row.conversationId));
      const flagged = yield* flaggedIn(scope);
      const unread = yield* unreadIn(scope, since, snoozed);
      return {
        inbox: yield* inboxCount(scope, since, snoozed),
        unread: new Set(unread.map((found) => found.conversationId)).size,
        flagged: flagged.filter((conversationId) => !hidden.has(conversationId)).length,
        snoozed: snoozed.conversations.length,
      };
    }),
    snoozeMarksFor: Effect.fn("Triage.snoozeMarksFor")(function* (conversationIds) {
      const { marks } = yield* resolveMarksFor(conversationIds);
      return marks;
    }),
  });
});

export const layer = Layer.effect(Triage, make);
