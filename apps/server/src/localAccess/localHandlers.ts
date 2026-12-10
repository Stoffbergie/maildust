import {
  LOCAL_DEFAULT_PAGE,
  LocalCaller,
  LocalRpcGroup,
  type AccountId,
  type ConversationPage,
  type ConversationSummary,
  type EngineStatus,
  type ListConversationsInput,
  type ListScope,
  type LocalConversationRow,
  type LocalPlace,
  type LocalSnoozeStatus,
  type MessageCursor,
  type SnoozeMark,
} from "@maildust/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { inboxPlacementOf } from "@maildust/shared/placement";
import { isHeldBack, saysItIsBack } from "@maildust/shared/threadStatus";

import * as BlockedMail from "../blocking/BlockedMail.ts";
import * as MailEngine from "../engine/MailEngine.ts";
import * as Triage from "../snooze/Triage.ts";
import * as MailStore from "../store/MailStore.ts";
import { LocalActivity } from "./LocalActivity.ts";
import { LocalDrafts } from "./LocalDrafts.ts";
import { makeLocalCursors } from "./localCursors.ts";
import { makeLocalAppearance } from "./localAppearance.ts";
import { makeLocalDrafting } from "./localDrafting.ts";
import { makeLocalWaiting } from "./localWaiting.ts";
import { makeLocalOrganise } from "./localOrganise.ts";
import { makeLocalReading } from "./localReading.ts";
import { makeLocalSending } from "./localSending.ts";
import { LocalHandles, mailboxEntry } from "./LocalHandles.ts";
import { localAccessError } from "./localErrors.ts";
import {
  allowedAccounts,
  conversationHandles,
  formatAddress,
  invalid,
  narrowedAccount,
  notFound,
  ownerTime,
  parseAddressInput,
  placeScope,
  resolveMailbox,
  timeInput,
  wholeSeconds,
} from "./localScope.ts";

/** How many store pages one list or search may read to fill a page for a narrowed connection. */
const MAX_PAGE_READS = 10;

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function problemsOf(status: EngineStatus): Array<string> {
  const problems: Array<string> = [];
  if (status.store._tag === "unavailable") {
    problems.push("Maildust cannot read Apple Mail's mailbox; ask the owner to open Maildust.");
  }
  if (status.mode === "readOnly") {
    problems.push("Maildust is running read-only: nothing can be changed or sent.");
  }
  if (!status.mail.running) {
    problems.push("Apple Mail is not running, so new mail is not arriving.");
  }
  if (status.automation === "denied") {
    problems.push("Maildust may not control Apple Mail, so organising and sending will fail.");
  }
  if (status.searchIndex.state === "building") {
    problems.push("Body search is still being built; search results may be incomplete.");
  }
  return problems;
}

/** The status the app's row shows: snoozed until a time, back and saying so, or none. */
function snoozeStatusOf(mark: SnoozeMark | undefined): LocalSnoozeStatus | undefined {
  if (mark === undefined) return undefined;
  if (isHeldBack(mark._tag)) return `until ${ownerTime(mark.wakeAt)}`;
  if (saysItIsBack(mark._tag)) return `back since ${ownerTime(mark.wakeAt)}`;
  return undefined;
}

function rowOf(row: ConversationSummary, handle: string): LocalConversationRow {
  const snooze = snoozeStatusOf(row.snooze);
  return {
    handle,
    accountId: row.latest.accountId,
    subject: row.latest.subject,
    from: formatAddress(row.latest.from),
    at: ownerTime(row.latest.receivedAt),
    ...(row.latest.snippet === "" ? {} : { snippet: row.latest.snippet }),
    ...(row.messageCount === 1 ? {} : { messages: row.messageCount }),
    ...(row.unreadCount === 0 ? {} : { unread: row.unreadCount }),
    ...(row.isFlagged ? { flagged: true as const } : {}),
    ...(row.hasAttachments ? { attachments: true as const } : {}),
    ...(snooze === undefined ? {} : { snooze }),
  };
}

/** Builds the shared local-access handler map once, used by both `/local/rpc` and `/local/mcp`. */
export const makeHandlers = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const triage = yield* Triage.Triage;
  const blockedMail = yield* BlockedMail.BlockedMail;
  const engine = yield* MailEngine.MailEngine;
  const handles = yield* LocalHandles;
  const reading = yield* makeLocalReading;
  const organise = yield* makeLocalOrganise;
  const drafting = yield* makeLocalDrafting;
  const sending = yield* makeLocalSending;
  const activity = yield* LocalActivity;
  const drafts = yield* LocalDrafts;
  const waiting = yield* makeLocalWaiting;
  const appearance = yield* makeLocalAppearance;
  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(LocalHandles, handles),
      Effect.provideService(MailStore.MailStore, store),
    );

  const cursors = makeLocalCursors();

  /**
   * The row as the caller may see it: only its messages in allowed accounts count, and its
   * newest allowed message stands for it. Undefined when none of its messages is allowed.
   */
  const scopedRow = Effect.fn("LocalAccess.scopedRow")(function* (
    row: ConversationSummary,
    allowed: ReadonlySet<string>,
    accountOf: ReadonlyMap<string, AccountId>,
  ) {
    const members = row.members.filter((member) =>
      allowed.has(accountOf.get(member.mailboxId) ?? ""),
    );
    const whole = members.length === row.members.length;
    if (whole && allowed.has(row.latest.accountId)) return row;
    if (members.length === 0) return undefined;
    const found = yield* store.resolveMessages(
      members.map((member) => ({ id: member.id, key: member.key, mailboxId: member.mailboxId })),
    );
    const summaries = found.flatMap((summary) => Option.toArray(summary));
    const latest = summaries[0];
    if (latest === undefined) return undefined;
    return {
      ...row,
      latest,
      messageCount: members.length,
      unreadCount: members.filter((member) => !member.isRead).length,
      isFlagged: members.some((member) => member.isFlagged),
      hasAttachments: summaries.some((summary) => summary.hasAttachments),
      members,
    };
  });

  /**
   * Reads store pages until `limit` rows in the caller's accounts and date range are found,
   * the store runs out, or the read budget is spent. Rows read beyond the limit wait in the
   * cursor for the next page.
   */
  const fillPage = Effect.fn("LocalAccess.fillPage")(function* <E>(options: {
    readonly request: unknown;
    readonly read: (
      cursor: MessageCursor | undefined,
      limit: number,
    ) => Effect.Effect<ConversationPage, E>;
    readonly cursor: string | undefined;
    readonly limit: number | undefined;
    readonly after: number | undefined;
    readonly before: number | undefined;
    readonly unread?: boolean | undefined;
    readonly attachments?: boolean | undefined;
    /** Newest first after any pinned rows, so a page ending before `after` ends the list. */
    readonly newestFirst: boolean;
    /** Rows placed ahead of the rest, such as flagged ones at the top of the inbox. */
    readonly pinned: (row: ConversationSummary) => boolean;
  }) {
    const caller = yield* LocalCaller;
    const allowed = yield* allowedAccounts;
    const limit = options.limit ?? LOCAL_DEFAULT_PAGE;
    const request = yield* encodeRequest({
      request: options.request,
      accounts: [...caller.accountIds].sort(),
    }).pipe(Effect.orDie);
    const start =
      options.cursor === undefined
        ? { storeCursor: undefined, exhausted: false, carry: [] }
        : yield* cursors.read(options.cursor, caller.id, request);
    const mailboxes = yield* store.listMailboxes;
    const accountOf = new Map<string, AccountId>(
      mailboxes.map((mailbox) => [mailbox.id, mailbox.accountId]),
    );
    const kept: Array<ConversationSummary> = [...start.carry];
    let storeCursor = start.storeCursor;
    let exhausted = start.exhausted;
    for (let reads = 0; reads < MAX_PAGE_READS; reads += 1) {
      if (exhausted || kept.length >= limit) break;
      const page = yield* options.read(storeCursor, limit - kept.length);
      for (const read of page.conversations) {
        const row = yield* scopedRow(read, allowed, accountOf);
        if (row === undefined) continue;
        if (options.unread === true && row.unreadCount === 0) continue;
        if (options.unread === false && row.unreadCount > 0) continue;
        if (options.attachments === true && !row.hasAttachments) continue;
        if (options.attachments === false && row.hasAttachments) continue;
        const receivedAt = Date.parse(row.latest.receivedAt);
        if (options.after !== undefined && receivedAt < options.after) continue;
        if (options.before !== undefined && receivedAt >= options.before) continue;
        kept.push(row);
      }
      const lastInOrder = page.conversations.findLast((row) => !options.pinned(row));
      const pastRange =
        options.newestFirst &&
        options.after !== undefined &&
        lastInOrder !== undefined &&
        Date.parse(lastInOrder.latest.receivedAt) < options.after;
      if (page.nextCursor === null || pastRange) exhausted = true;
      else storeCursor = page.nextCursor;
    }
    const shown = kept.slice(0, limit);
    const carry = kept.slice(limit);
    const hasMore = carry.length > 0 || !exhausted;
    const cursor = hasMore
      ? yield* cursors.save({ connectionId: caller.id, request, storeCursor, exhausted, carry })
      : null;
    const rowHandles = yield* services(conversationHandles(shown));
    return {
      conversations: shown.map((row, index) => rowOf(row, rowHandles[index] ?? "")),
      ...(cursor === null ? {} : { cursor }),
    };
  });

  const listPage = (request: ListConversationsInput, options?: MailStore.InboxStartOptions) =>
    triage
      .listConversations(request, options)
      .pipe(Effect.flatMap((page) => blockedMail.hideFromInbox(request, page)));

  const normalizeFromAddresses = Effect.fn("LocalAccess.normalizeFromAddresses")(function* (
    raw: ReadonlyArray<string> | undefined,
  ) {
    if (raw === undefined || raw.length === 0) return undefined;
    const normalized: Array<string> = [];
    for (const entry of raw) {
      const parsed = parseAddressInput(entry);
      if (parsed === null) {
        return yield* invalid(
          `Invalid sender address "${entry}" in from.`,
          'Pass email addresses (e.g. name@example.com or "Name <name@example.com>"), call people to look up an address, or search by name in query.',
        );
      }
      normalized.push(parsed.address.toLowerCase());
    }
    return [...new Set(normalized)];
  });

  const checkDateOrder = Effect.fn("LocalAccess.checkDateOrder")(function* (
    after: number | undefined,
    before: number | undefined,
  ) {
    if (after !== undefined && before !== undefined && after > before) {
      return yield* invalid(
        "after must be earlier than before.",
        "Swap after and before, or check the date range.",
      );
    }
  });

  const scopeOf = Effect.fn("LocalAccess.scopeOf")(function* (input: {
    readonly place?: LocalPlace;
    readonly mailbox?: string;
    readonly account?: AccountId;
  }) {
    if (input.place !== undefined && input.mailbox !== undefined) {
      return yield* invalid(
        "Pass either place or mailbox, not both.",
        "Omit place when passing a mailbox handle, or omit mailbox when passing a place.",
      );
    }
    const accountId = yield* narrowedAccount(input.account);
    if (input.mailbox === undefined) return placeScope(input.place ?? "inbox", accountId);
    const mailbox = yield* services(resolveMailbox(input.mailbox));
    if (input.account !== undefined && mailbox.accountId !== input.account) {
      return yield* invalid(
        `That mailbox belongs to account ${mailbox.accountId}, not ${input.account}.`,
        "Omit account when filtering by mailbox, or pass its own account.",
      );
    }
    const scope: ListScope = { _tag: "mailbox", mailboxId: mailbox.id };
    return scope;
  });

  const accountCounts = Effect.fn("LocalAccess.accountCounts")(function* (accountId: AccountId) {
    const counts = yield* triage.countAccount(accountId);
    return {
      inbox: counts.inbox,
      ...(counts.unread === 0 ? {} : { unread: counts.unread }),
      ...(counts.flagged === 0 ? {} : { flagged: counts.flagged }),
      ...(counts.snoozed === 0 ? {} : { snoozed: counts.snoozed }),
    };
  });

  return LocalRpcGroup.of({
    overview: Effect.fn("LocalAccess.overview")(function* (input) {
      const caller = yield* LocalCaller;
      const allowed = new Set<string>(caller.accountIds);
      for (const accountId of input.accounts ?? []) {
        if (!allowed.has(accountId)) return yield* notFound("account");
      }
      const selected = new Set<string>(input.accounts ?? caller.accountIds);
      const mailboxScope = input.mailboxes ?? "custom";
      const timeZone = DateTime.zoneMakeLocal();
      const now = DateTime.setZone(yield* DateTime.now, timeZone);
      const [status, accounts, allMailboxes, windowOpen] = yield* Effect.all(
        [
          engine.status,
          selected.size === 0 ? Effect.succeed([]) : store.listAccounts,
          selected.size === 0 || mailboxScope === "none" ? Effect.succeed([]) : store.listMailboxes,
          drafts.hasWindow,
        ],
        { concurrency: "unbounded" },
      );
      const ownAccounts = accounts.filter((account) => selected.has(account.id));
      const mailboxes = allMailboxes.filter((mailbox) => {
        if (!selected.has(mailbox.accountId)) return false;
        if (mailboxScope === "all") return true;
        if (mailboxScope === "roles") return mailbox.role !== "other";
        if (mailboxScope === "custom") return mailbox.role === "other";
        return false;
      });
      const mailboxHandles = yield* handles.remember(
        mailboxes.map((mailbox) => mailboxEntry({ accountId: mailbox.accountId, id: mailbox.id })),
      );
      const mailboxesByAccount = new Map<
        AccountId,
        Array<{
          readonly handle: string;
          readonly path: string;
          readonly role?: (typeof mailboxes)[number]["role"];
        }>
      >();
      mailboxes.forEach((mailbox, index) => {
        const list = mailboxesByAccount.get(mailbox.accountId) ?? [];
        list.push({
          handle: mailboxHandles[index] ?? "",
          path: mailbox.path.join("/"),
          ...(mailbox.role === "other" ? {} : { role: mailbox.role }),
        });
        mailboxesByAccount.set(mailbox.accountId, list);
      });
      const counts = yield* Effect.forEach(ownAccounts, (account) => accountCounts(account.id), {
        concurrency: 4,
      });
      const problems = problemsOf(status);
      return {
        connection: { name: caller.name, groups: caller.groups, sendTo: caller.sendTo },
        accounts: ownAccounts.map((account, index) => {
          const addresses = account.identities.map((identity) => identity.address);
          const accountMailboxes = mailboxesByAccount.get(account.id);
          return {
            id: account.id,
            name: account.name,
            kind: account.kind,
            ...(addresses.length === 0 ? {} : { addresses }),
            counts: counts[index] ?? { inbox: 0 },
            ...(accountMailboxes === undefined || accountMailboxes.length === 0
              ? {}
              : { mailboxes: accountMailboxes }),
          };
        }),
        windowOpen,
        ...(problems.length === 0 ? {} : { problems }),
        now: wholeSeconds(DateTime.formatIsoOffset(now)),
        timeZone: DateTime.zoneToString(timeZone),
      };
    }, Effect.mapError(localAccessError)),
    list: Effect.fn("LocalAccess.list")(function* (input) {
      const scope = yield* scopeOf(input);
      const after = yield* timeInput("after", input.after);
      const before = yield* timeInput("before", input.before);
      yield* checkDateOrder(after, before);
      const unreadOnly = input.unread === true;
      const listOptions: MailStore.InboxStartOptions = {
        ...(input.after === undefined ? {} : { receivedSince: input.after }),
        ...(input.before === undefined ? {} : { receivedBefore: input.before }),
        ...(unreadOnly ? { unreadOnly: true } : {}),
      };
      const inbox =
        scope._tag === "unifiedInbox" || (scope._tag === "place" && scope.role === "inbox");
      return yield* fillPage({
        request: { ...input, cursor: undefined, limit: undefined },
        read: (cursor, limit) =>
          listPage({ scope, limit, ...(cursor === undefined ? {} : { cursor }) }, listOptions),
        cursor: input.cursor,
        limit: input.limit,
        after,
        before,
        unread: input.unread,
        newestFirst: scope._tag !== "snoozed",
        pinned: (row) => inbox && inboxPlacementOf(row) !== "recent",
      });
    }, Effect.mapError(localAccessError)),
    search: Effect.fn("LocalAccess.search")(function* (input) {
      if (input.query !== undefined && input.query.trim() === "") {
        return yield* invalid(
          "Search query cannot be blank.",
          "Give words to search for, or omit query when using filters.",
        );
      }
      const hasFilter =
        (input.from !== undefined && input.from.length > 0) ||
        input.account !== undefined ||
        input.place !== undefined ||
        input.mailbox !== undefined ||
        input.attachments !== undefined ||
        input.unread !== undefined ||
        input.after !== undefined ||
        input.before !== undefined;
      if (input.query === undefined && !hasFilter) {
        return yield* invalid(
          "Give a search query or at least one filter.",
          "Pass words to search for, or filter with from, attachments, unread, account, place, mailbox, after or before.",
        );
      }
      const senders = yield* normalizeFromAddresses(input.from);
      const accountId = yield* narrowedAccount(input.account);
      const after = yield* timeInput("after", input.after);
      const before = yield* timeInput("before", input.before);
      yield* checkDateOrder(after, before);
      const scope =
        input.place === undefined && input.mailbox === undefined
          ? {}
          : { scope: yield* scopeOf(input) };
      const filters = {
        ...(senders === undefined ? {} : { senders }),
        ...(accountId === undefined ? {} : { accountId }),
        ...(input.attachments === true ? { hasAttachment: true } : {}),
        ...(input.unread === true ? { unread: true } : {}),
        ...(input.after === undefined ? {} : { receivedAfter: input.after }),
        ...(input.before === undefined ? {} : { receivedBefore: input.before }),
      };
      return yield* fillPage({
        request: { ...input, cursor: undefined, limit: undefined },
        read: (cursor, limit) =>
          triage.searchConversations({
            query: input.query ?? "",
            filters,
            limit,
            ...scope,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        cursor: input.cursor,
        limit: input.limit,
        after,
        before,
        unread: input.unread,
        attachments: input.attachments,
        newestFirst: true,
        pinned: () => false,
      });
    }, Effect.mapError(localAccessError)),
    conversations: (input) => reading.conversations(input).pipe(Effect.mapError(localAccessError)),
    message: (input) => reading.message(input).pipe(Effect.mapError(localAccessError)),
    attachment: (input) =>
      reading.attachment(input.attachment).pipe(Effect.mapError(localAccessError)),
    people: (input) => reading.people(input).pipe(Effect.mapError(localAccessError)),
    update: (input) => organise.update(input).pipe(Effect.mapError(localAccessError)),
    sweep: (input) => organise.sweep(input).pipe(Effect.mapError(localAccessError)),
    unsubscribe: (input) => organise.unsubscribe(input).pipe(Effect.mapError(localAccessError)),
    block: (input) => organise.block(input).pipe(Effect.mapError(localAccessError)),
    undo: (input) => organise.undo(input).pipe(Effect.mapError(localAccessError)),
    draft: (input) => drafting.draft(input).pipe(Effect.mapError(localAccessError)),
    send: (input) => sending.send(input).pipe(Effect.mapError(localAccessError)),
    sendStatus: (input) => sending.status(input).pipe(Effect.mapError(localAccessError)),
    wait: (input) => waiting.wait(input).pipe(Effect.mapError(localAccessError)),
    theme: (input) => appearance.run(input),
    activity: Effect.fn("LocalAccess.activity")(function* (input) {
      const caller = yield* LocalCaller;
      const page = yield* activity.forConnection(
        caller.id,
        input.limit ?? LOCAL_DEFAULT_PAGE,
        input.offset ?? 0,
      );
      return {
        ...page,
        entries: page.entries.map((entry) => ({ ...entry, at: ownerTime(entry.at) })),
      };
    }),
  });
});
