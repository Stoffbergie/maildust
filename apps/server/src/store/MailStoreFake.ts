import {
  AccountNotFoundError,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  DEFAULT_PAGE_SIZE,
  InvalidCursorError,
  MAX_CONVERSATION_MEMBERS,
  MailboxNotFoundError,
  MessageCursor,
  MessageNotFoundError,
  type AccountId,
  type Address,
  type ConversationSummary,
  type ListScope,
  type MailboxId,
  type Mailbox,
  type MessageRef,
  type MessageSummary,
  type SearchField,
  type SearchFilters,
  type ConversationId,
} from "@maildust/contracts";
import { isAutomatedMessage } from "@maildust/shared/senderKind";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as FakeMailData from "../fake/FakeMailData.ts";
import { inviteFromParts, isCalendarPart } from "../invites/calendarInvite.ts";
import { type FakeMailState, type FakeMessage, findMessage } from "../fake/fakeSeed.ts";
import * as MailStore from "./MailStore.ts";
import { htmlToPlainText } from "./messageHtml.ts";
import { sanitizeMessageHtml } from "./messageHtml.ts";
import { withPreviewFacts } from "../attachmentPreview/previewFacts.ts";
import { bytesAccess } from "../attachmentPreview/randomAccess.ts";

const ALL_SEARCH_FIELDS: ReadonlyArray<SearchField> = ["subject", "sender", "body"];
const HIDDEN_FROM_FLAGGED = new Set(["trash", "junk", "drafts"]);
const HIDDEN_FROM_UNREAD = new Set(["trash", "junk", "sent", "drafts"]);

function newestFirst(left: FakeMessage, right: FakeMessage): number {
  if (left.summary.receivedAt === right.summary.receivedAt) {
    return Number(right.summary.id) - Number(left.summary.id);
  }
  return left.summary.receivedAt < right.summary.receivedAt ? 1 : -1;
}

function mailboxRole(state: FakeMailState, message: FakeMessage) {
  return state.mailboxes.find((mailbox) => mailbox.id === message.summary.mailboxId)?.role;
}

function isInMailbox(message: FakeMessage, mailboxId: MailboxId): boolean {
  return message.summary.mailboxId === mailboxId || message.summary.labels.includes(mailboxId);
}

function matchesAccount(message: FakeMessage, accountId: AccountId | undefined): boolean {
  return accountId === undefined || message.summary.accountId === accountId;
}

const checkAccount = Effect.fn("MailStoreFake.checkAccount")(function* (
  state: FakeMailState,
  accountId: AccountId,
) {
  const exists = state.accounts.some((account) => account.id === accountId);
  if (!exists) return yield* new AccountNotFoundError({ accountId });
});

const checkScope = Effect.fn("MailStoreFake.checkScope")(function* (
  state: FakeMailState,
  scope: ListScope,
) {
  if (scope._tag === "mailbox") {
    const exists = state.mailboxes.some((mailbox) => mailbox.id === scope.mailboxId);
    if (!exists) return yield* new MailboxNotFoundError({ mailboxId: scope.mailboxId });
  }
  const hasAccountFilter =
    scope._tag === "flagged" ||
    scope._tag === "unread" ||
    scope._tag === "place" ||
    scope._tag === "snoozed";
  if (hasAccountFilter && scope.accountId !== undefined) {
    yield* checkAccount(state, scope.accountId);
  }
});

function isInPlace(
  state: FakeMailState,
  message: FakeMessage,
  role: Mailbox["role"],
  accountId: AccountId | undefined,
): boolean {
  if (role === "archive" && isSentLabelled(state, message)) return false;
  return state.mailboxes.some(
    (mailbox) =>
      mailbox.role === role &&
      (accountId === undefined || mailbox.accountId === accountId) &&
      isInMailbox(message, mailbox.id),
  );
}

/** Gmail's sent mail sits in All Mail with a Sent label; it is not archived. */
function isSentLabelled(state: FakeMailState, message: FakeMessage): boolean {
  return state.mailboxes.some(
    (mailbox) => mailbox.role === "sent" && message.summary.labels.includes(mailbox.id),
  );
}

function unreadInInboxes(state: FakeMailState): ReadonlyArray<MailStore.UnreadInInbox> {
  const found = new Map<string, MailStore.UnreadInInbox>();
  for (const message of state.messages.values()) {
    if (message.summary.isRead || !isInPlace(state, message, "inbox", undefined)) continue;
    const { conversationId, accountId } = message.summary;
    found.set(`${conversationId} ${accountId}`, { conversationId, accountId });
  }
  return [...found.values()];
}

function showsOwnMail(state: FakeMailState, scope: ListScope): boolean {
  if (scope._tag === "place") return scope.role === "sent" || scope.role === "drafts";
  if (scope._tag !== "mailbox") return false;
  const mailbox = state.mailboxes.find((candidate) => candidate.id === scope.mailboxId);
  return mailbox?.role === "sent" || mailbox?.role === "drafts";
}

function inScope(state: FakeMailState, scope: ListScope, message: FakeMessage): boolean {
  switch (scope._tag) {
    case "unifiedInbox":
      return isInPlace(state, message, "inbox", undefined);
    case "snoozed":
      return isInPlace(state, message, "inbox", scope.accountId);
    case "place":
      return isInPlace(state, message, scope.role, scope.accountId);
    case "mailbox":
      return isInMailbox(message, scope.mailboxId);
    case "flagged": {
      const role = mailboxRole(state, message) ?? "other";
      return (
        message.summary.isFlagged &&
        !HIDDEN_FROM_FLAGGED.has(role) &&
        matchesAccount(message, scope.accountId)
      );
    }
    case "unread": {
      const role = mailboxRole(state, message) ?? "other";
      return (
        !message.summary.isRead &&
        !HIDDEN_FROM_UNREAD.has(role) &&
        matchesAccount(message, scope.accountId)
      );
    }
  }
}

/** Whether a list shows a trash: a trash place, or one trash mailbox. */
function isTrashScope(state: FakeMailState, scope: ListScope): boolean {
  if (scope._tag === "place") return scope.role === "trash";
  if (scope._tag !== "mailbox") return false;
  return state.mailboxes.find((mailbox) => mailbox.id === scope.mailboxId)?.role === "trash";
}

function matchesQuery(message: FakeMessage, query: string, fields: ReadonlyArray<SearchField>) {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return fields.some((field) => {
    switch (field) {
      case "subject":
        return message.summary.subject.toLowerCase().includes(needle);
      case "sender":
        return (
          message.summary.from.address.toLowerCase().includes(needle) ||
          (message.summary.from.name ?? "").toLowerCase().includes(needle)
        );
      case "body":
        if (message.text.toLowerCase().includes(needle)) return true;
        return (
          message.html !== null && htmlToPlainText(message.html).toLowerCase().includes(needle)
        );
    }
  });
}

function matchesFilters(message: FakeMessage, filters: SearchFilters | undefined): boolean {
  if (filters === undefined) return true;
  const senders = filters.senders ?? [];
  if (
    senders.length > 0 &&
    !senders.some((sender) => sender.toLowerCase() === message.summary.from.address.toLowerCase())
  ) {
    return false;
  }
  if (filters.accountId !== undefined && message.summary.accountId !== filters.accountId) {
    return false;
  }
  if (filters.hasAttachment === true && !message.summary.hasAttachments) return false;
  if (filters.unread === true && message.summary.isRead) return false;
  if (filters.automated === true && !isAutomatedMessage(message.summary)) return false;
  if (filters.automated === false && isAutomatedMessage(message.summary)) return false;
  const receivedAt = Date.parse(message.summary.receivedAt);
  if (filters.receivedAfter !== undefined && receivedAt < Date.parse(filters.receivedAfter)) {
    return false;
  }
  if (filters.receivedBefore !== undefined && receivedAt >= Date.parse(filters.receivedBefore)) {
    return false;
  }
  return true;
}

const MAX_PARTICIPANTS = 4;

function distinctSenders(senders: ReadonlyArray<Address>): ReadonlyArray<Address> {
  const seen = new Set<string>();
  const distinct: Array<Address> = [];
  for (const sender of senders) {
    const id = sender.address.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    distinct.push(sender);
    if (distinct.length === MAX_PARTICIPANTS) break;
  }
  return distinct;
}

/** Whether a listing of the scope holds the message: `settledBefore` adds older inbox mail to an archive place. */
function inListing(
  state: FakeMailState,
  scope: ListScope,
  message: FakeMessage,
  settledBefore: string | undefined,
): boolean {
  if (inScope(state, scope, message)) return true;
  const isArchivePlace = scope._tag === "place" && scope.role === "archive";
  if (!isArchivePlace || settledBefore === undefined) return false;
  return (
    isInPlace(state, message, "inbox", scope.accountId) &&
    Date.parse(message.summary.receivedAt) < Date.parse(settledBefore)
  );
}

/** The conversations an archive place leaves out with `settledWithoutInbox`: those with inbox mail. */
function withInboxMail(
  state: FakeMailState,
  scope: ListScope,
  options: MailStore.InboxStartOptions,
): ReadonlyArray<ConversationId> {
  const isArchivePlace = scope._tag === "place" && scope.role === "archive";
  if (!isArchivePlace || options.settledWithoutInbox !== true) return [];
  return [...state.messages.values()]
    .filter((message) => isInPlace(state, message, "inbox", undefined))
    .map((message) => message.summary.conversationId);
}

/** Groups matching messages into conversations, newest conversation first, the way the store does. */
function toConversations(matching: ReadonlyArray<FakeMessage>): ReadonlyArray<ConversationSummary> {
  const groups = new Map<string, Array<FakeMessage>>();
  for (const message of [...matching].sort(newestFirst)) {
    const group = groups.get(message.summary.conversationId) ?? [];
    group.push(message);
    groups.set(message.summary.conversationId, group);
  }
  const conversations: Array<ConversationSummary> = [];
  for (const group of groups.values()) {
    const latest = group[0];
    if (latest === undefined) continue;
    conversations.push({
      conversationId: latest.summary.conversationId,
      latest: latest.summary,
      messageCount: group.length,
      unreadCount: group.filter((message) => !message.summary.isRead).length,
      isFlagged: group.some((message) => message.summary.isFlagged),
      hasAttachments: group.some((message) => message.summary.hasAttachments),
      participants: distinctSenders(group.map((message) => message.summary.from)),
      members: group.slice(0, MAX_CONVERSATION_MEMBERS).map((message) => ({
        id: message.summary.id,
        key: message.summary.key,
        mailboxId: message.summary.mailboxId,
        labels: message.summary.labels,
        isRead: message.summary.isRead,
        isFlagged: message.summary.isFlagged,
      })),
    });
  }
  return conversations;
}

function conversationCursor(receivedAt: number, messageId: number): MessageCursor {
  return MessageCursor.make(`v1.${receivedAt}.${messageId}`);
}

/** Where a conversation page goes on, the way the store does: after a newest message's time and id. */
const decodeKeyset = Effect.fn("MailStoreFake.decodeKeyset")(function* (
  cursor: MessageCursor | undefined,
) {
  if (cursor === undefined) return null;
  const match = /^v1\.(-?\d+)\.(\d+)$/.exec(cursor);
  if (match === null) return yield* new InvalidCursorError();
  return { receivedAt: Number(match[1]), messageId: Number(match[2]) };
});

const conversationPage = Effect.fn("MailStoreFake.conversationPage")(function* (
  matching: ReadonlyArray<FakeMessage>,
  cursor: MessageCursor | undefined,
  limit: number | undefined,
  options: Pick<
    MailStore.InboxStartOptions,
    "receivedSince" | "receivedBefore" | "unreadOnly"
  > = {},
) {
  const after = yield* decodeKeyset(cursor);
  const size = limit ?? DEFAULT_PAGE_SIZE;
  const all = toConversations(matching).filter((row) => {
    if (!MailStore.matchesListFilter(row, options)) return false;
    const receivedAt = Date.parse(row.latest.receivedAt);
    if (after === null || receivedAt < after.receivedAt) return true;
    return receivedAt === after.receivedAt && Number(row.latest.id) < after.messageId;
  });
  const slice = all.slice(0, size);
  const last = slice.at(-1);
  const hasMore = all.length > size && last !== undefined;
  return {
    conversations: slice,
    nextCursor: hasMore
      ? conversationCursor(Date.parse(last.latest.receivedAt), Number(last.latest.id))
      : null,
  };
});

const decodeOffset = Effect.fn("MailStoreFake.decodeOffset")(function* (
  cursor: MessageCursor | undefined,
) {
  if (cursor === undefined) return 0;
  const match = /^offset:(\d+)$/.exec(cursor);
  if (match === null) return yield* new InvalidCursorError();
  return Number(match[1]);
});

const page = Effect.fn("MailStoreFake.page")(function* (
  matching: ReadonlyArray<FakeMessage>,
  cursor: MessageCursor | undefined,
  limit: number | undefined,
) {
  const offset = yield* decodeOffset(cursor);
  const size = limit ?? DEFAULT_PAGE_SIZE;
  const sorted = [...matching].sort(newestFirst);
  const slice = sorted.slice(offset, offset + size);
  const nextOffset = offset + slice.length;
  return {
    messages: slice.map((message) => message.summary),
    nextCursor: nextOffset < sorted.length ? MessageCursor.make(`offset:${nextOffset}`) : null,
  };
});

function withCounts(state: FakeMailState): ReadonlyArray<Mailbox> {
  return state.mailboxes.map((mailbox) => {
    let totalCount = 0;
    let unreadCount = 0;
    for (const message of state.messages.values()) {
      if (!isInMailbox(message, mailbox.id)) continue;
      totalCount += 1;
      if (!message.summary.isRead) unreadCount += 1;
    }
    return { ...mailbox, totalCount, unreadCount };
  });
}

const IMPORT_FOLDER = /^Import(-\d+)?$/;

function isImported(state: FakeMailState, message: FakeMessage): boolean {
  const mailbox = state.mailboxes.find((candidate) => candidate.id === message.summary.mailboxId);
  return mailbox !== undefined && IMPORT_FOLDER.test(mailbox.path[0] ?? "");
}

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;

  const findOrFail = Effect.fn("MailStoreFake.findOrFail")(function* (ref: MessageRef) {
    const message = findMessage(yield* data.read, ref);
    if (message === undefined) return yield* new MessageNotFoundError({ messageKey: ref.key });
    return message;
  });

  return MailStore.MailStore.of({
    access: Effect.succeed({ _tag: "readable" }),
    listAccounts: Effect.map(data.read, (state) =>
      state.accounts.filter((account) =>
        state.mailboxes.some(
          (mailbox) =>
            mailbox.accountId === account.id && !IMPORT_FOLDER.test(mailbox.path[0] ?? ""),
        ),
      ),
    ),
    listMailboxes: Effect.map(data.read, (state) =>
      withCounts(state).filter((mailbox) => !IMPORT_FOLDER.test(mailbox.path[0] ?? "")),
    ),
    listMessages: Effect.fn("MailStoreFake.listMessages")(function* (input) {
      const state = yield* data.read;
      yield* checkScope(state, input.scope);
      const matching = [...state.messages.values()].filter((message) =>
        inScope(state, input.scope, message),
      );
      return yield* page(matching, input.cursor, input.limit);
    }),
    searchMessages: Effect.fn("MailStoreFake.searchMessages")(function* (input) {
      const state = yield* data.read;
      const scope = input.scope;
      if (scope !== undefined) yield* checkScope(state, scope);
      const fields = input.fields ?? ALL_SEARCH_FIELDS;
      const matching = [...state.messages.values()].filter(
        (message) =>
          (scope === undefined || inScope(state, scope, message)) &&
          matchesQuery(message, input.query, fields),
      );
      return yield* page(matching, input.cursor, input.limit);
    }),
    cursorAt: ({ receivedAt, messageId }) =>
      conversationCursor(
        receivedAt,
        messageId === null ? Number.MAX_SAFE_INTEGER : Number(messageId),
      ),
    cursorTime: (cursor) => {
      const match = /^v1\.(-?\d+)\.(\d+)$/.exec(cursor);
      return match === null ? null : Number(match[1]);
    },
    snapshot: Effect.fn("MailStoreFake.snapshot")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* effect;
    }),
    listConversations: Effect.fn("MailStoreFake.listConversations")(function* (
      input,
      options = {},
    ) {
      const state = yield* data.read;
      yield* checkScope(state, input.scope);
      const scope = input.scope;
      const excluded = new Set([
        ...(options.settledExcluding ?? []),
        ...withInboxMail(state, scope, options),
      ]);
      const matching = [...state.messages.values()].filter(
        (message) =>
          !excluded.has(message.summary.conversationId) &&
          inListing(state, scope, message, options.settledBefore),
      );
      const result = yield* conversationPage(matching, input.cursor, input.limit, options);
      if (!showsOwnMail(state, input.scope)) return result;
      return {
        ...result,
        conversations: result.conversations.map((conversation) => ({
          ...conversation,
          recipients: (state.messages.get(conversation.latest.id)?.to ?? []).slice(0, 4),
        })),
      };
    }),
    searchConversations: Effect.fn("MailStoreFake.searchConversations")(function* (input, within) {
      const state = yield* data.read;
      const scope = input.scope;
      if (scope !== undefined) yield* checkScope(state, scope);
      const accountFilter = input.filters?.accountId;
      if (accountFilter !== undefined) yield* checkAccount(state, accountFilter);
      const fields = input.fields ?? ALL_SEARCH_FIELDS;
      const shown = within === undefined ? null : new Set(within);
      const matching = [...state.messages.values()].filter(
        (message) =>
          !isImported(state, message) &&
          (shown === null || shown.has(message.summary.id)) &&
          (scope === undefined
            ? mailboxRole(state, message) !== "trash"
            : inScope(state, scope, message)) &&
          matchesQuery(message, input.query, fields) &&
          matchesFilters(message, input.filters),
      );
      return yield* conversationPage(matching, input.cursor, input.limit);
    }),
    getConversation: Effect.fn("MailStoreFake.getConversation")(function* (input) {
      const state = yield* data.read;
      const fromTrash = input.scope !== undefined && isTrashScope(state, input.scope);
      const messages: Array<MessageSummary> = [];
      for (const message of state.messages.values()) {
        if (message.summary.conversationId !== input.conversationId) continue;
        if (!fromTrash && mailboxRole(state, message) === "trash") continue;
        messages.push(message.summary);
      }
      messages.sort((left, right) => (left.receivedAt < right.receivedAt ? -1 : 1));
      return { conversationId: input.conversationId, messages };
    }),
    countScopes: Effect.map(data.read, (state) => {
      let flagged = 0;
      let unread = 0;
      for (const message of state.messages.values()) {
        if (inScope(state, { _tag: "flagged" }, message)) flagged += 1;
        if (inScope(state, { _tag: "unread" }, message)) unread += 1;
      }
      return { flagged, unread };
    }),
    inboxConversationIdsSince: Effect.fn("MailStoreFake.inboxConversationIdsSince")(
      function* (since, accountId) {
        const state = yield* data.read;
        const found = new Set<ConversationId>();
        for (const message of state.messages.values()) {
          const recent = Date.parse(message.summary.receivedAt) >= Date.parse(since);
          if (recent && isInPlace(state, message, "inbox", accountId)) {
            found.add(message.summary.conversationId);
          }
        }
        return [...found];
      },
    ),
    inboxUnreadAmong: Effect.fn("MailStoreFake.inboxUnreadAmong")(function* (conversationIds) {
      const state = yield* data.read;
      const wanted = new Set(conversationIds);
      return unreadInInboxes(state).filter((unread) => wanted.has(unread.conversationId));
    }),
    countInboxConversations: Effect.fn("MailStoreFake.countInboxConversations")(
      function* (accountId) {
        const state = yield* data.read;
        const conversations = new Set<string>();
        for (const message of state.messages.values()) {
          if (isInPlace(state, message, "inbox", accountId)) {
            conversations.add(message.summary.conversationId);
          }
        }
        return conversations.size;
      },
    ),
    flaggedConversationIds: Effect.fn("MailStoreFake.flaggedConversationIds")(function* (scope) {
      const state = yield* data.read;
      yield* checkScope(state, scope);
      const flagged = [...state.messages.values()].filter(
        (message) => message.summary.isFlagged && inScope(state, scope, message),
      );
      return [
        ...new Set(flagged.sort(newestFirst).map((message) => message.summary.conversationId)),
      ];
    }),
    conversationsByIds: Effect.fn("MailStoreFake.conversationsByIds")(function* (
      scope,
      conversationIds,
      options = {},
    ) {
      const state = yield* data.read;
      yield* checkScope(state, scope);
      const wanted = new Set(conversationIds);
      const excluded = new Set(withInboxMail(state, scope, options));
      const matching = [...state.messages.values()].filter(
        (message) =>
          wanted.has(message.summary.conversationId) &&
          !excluded.has(message.summary.conversationId) &&
          inListing(state, scope, message, options.settledBefore),
      );
      return toConversations(matching);
    }),
    conversationIdsForKeys: Effect.fn("MailStoreFake.conversationIdsForKeys")(function* (groups) {
      const state = yield* data.read;
      const byKey = new Map<string, Set<ConversationId>>();
      for (const message of state.messages.values()) {
        if (isImported(state, message)) continue;
        const found = byKey.get(message.summary.key) ?? new Set<ConversationId>();
        found.add(message.summary.conversationId);
        byKey.set(message.summary.key, found);
      }
      return groups.map((keys) => {
        for (const key of keys) {
          const found = byKey.get(key);
          if (found !== undefined) return [...found];
        }
        return [];
      });
    }),
    inboxUnread: Effect.map(data.read, unreadInInboxes),
    searchIndexStatus: Effect.map(data.read, (state) => ({
      state: "ready" as const,
      indexed: state.messages.size,
      total: state.messages.size,
    })),
    getMessageDetail: Effect.fn("MailStoreFake.getMessageDetail")(function* (ref) {
      const message = yield* findOrFail(ref);
      const html = message.bodyDownloaded
        ? sanitizeMessageHtml(message.html, { inlineImages: new Map() })
        : null;
      const invite = inviteFromParts(
        message.attachments
          .filter((attachment) => isCalendarPart(attachment.meta) && attachment.meta.isDownloaded)
          .map((attachment) => ({ id: attachment.meta.id, bytes: attachment.data })),
      );
      return {
        summary: message.summary,
        sentAt: message.sentAt,
        to: message.to,
        cc: message.cc,
        bcc: [],
        replyTo: message.replyTo,
        replyHeaders: message.replyHeaders,
        body: {
          html,
          text: message.bodyDownloaded ? message.text : null,
          isDownloaded: message.bodyDownloaded,
        },
        attachments: message.attachments.map((attachment) =>
          withPreviewFacts(
            attachment.meta,
            attachment.meta.isDownloaded ? bytesAccess(attachment.data) : null,
          ),
        ),
        ...(message.unsubscribe === undefined ? {} : { unsubscribe: message.unsubscribe }),
        ...(invite === null ? {} : { invite }),
      };
    }),
    findMessagesByKey: Effect.fn("MailStoreFake.findMessagesByKey")(function* (key) {
      const state = yield* data.read;
      return [...state.messages.values()]
        .filter((message) => message.summary.key === key && !isImported(state, message))
        .map((message) => message.summary);
    }),
    getAttachment: Effect.fn("MailStoreFake.getAttachment")(function* (ref, attachmentId) {
      const message = yield* findOrFail(ref);
      const attachment = message.attachments.find(
        (candidate) => candidate.meta.id === attachmentId,
      );
      if (attachment === undefined) {
        return yield* new AttachmentNotFoundError({ messageKey: ref.key, attachmentId });
      }
      if (!attachment.meta.isDownloaded) {
        return yield* new AttachmentNotDownloadedError({ messageKey: ref.key, attachmentId });
      }
      return {
        id: attachment.meta.id,
        fileName: attachment.meta.fileName,
        mimeType: attachment.meta.mimeType,
        data: attachment.data,
      };
    }),
    findImportedMailboxPath: Effect.fn("MailStoreFake.findImportedMailboxPath")(
      function* (mailboxName) {
        const state = yield* data.read;
        const imported = state.mailboxes.find(
          (mailbox) =>
            mailbox.path.length === 2 &&
            mailbox.path[1] === mailboxName &&
            IMPORT_FOLDER.test(mailbox.path[0] ?? "") &&
            [...state.messages.values()].some(
              (message) => message.summary.mailboxId === mailbox.id,
            ),
        );
        return imported === undefined ? Option.none() : Option.some(imported.path);
      },
    ),
    configuredArchivePath: Effect.fn("MailStoreFake.configuredArchivePath")(function* () {
      return yield* Effect.succeed(null);
    }),
    resolveMessages: Effect.fn("MailStoreFake.resolveMessages")(function* (refs) {
      const state = yield* data.read;
      return refs.map((ref) =>
        Option.map(Option.fromUndefinedOr(findMessage(state, ref)), (message) => message.summary),
      );
    }),
  });
});

export const layer = Layer.effect(MailStore.MailStore, make).pipe(
  Layer.provide(FakeMailData.layer),
);
