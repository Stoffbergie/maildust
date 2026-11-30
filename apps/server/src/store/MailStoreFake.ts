import {
  AccountNotFoundError,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  DEFAULT_PAGE_SIZE,
  InvalidCursorError,
  MailboxNotFoundError,
  MessageCursor,
  MessageNotFoundError,
  type AccountId,
  type ListScope,
  type MailboxId,
  type Mailbox,
  type MessageRef,
  type MessageSummary,
  type SearchField,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as FakeMailData from "../fake/FakeMailData.ts";
import { type FakeMailState, type FakeMessage, findMessage } from "../fake/fakeSeed.ts";
import * as MailStore from "./MailStore.ts";

const ALL_SEARCH_FIELDS: ReadonlyArray<SearchField> = ["subject", "sender", "body"];
const HIDDEN_FROM_FLAGGED_AND_UNREAD = new Set(["trash", "junk", "sent", "drafts"]);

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

const checkScope = Effect.fn("MailStoreFake.checkScope")(function* (
  state: FakeMailState,
  scope: ListScope,
) {
  if (scope._tag === "mailbox") {
    const exists = state.mailboxes.some((mailbox) => mailbox.id === scope.mailboxId);
    if (!exists) return yield* new MailboxNotFoundError({ mailboxId: scope.mailboxId });
  }
  if ((scope._tag === "flagged" || scope._tag === "unread") && scope.accountId !== undefined) {
    const accountId = scope.accountId;
    const exists = state.accounts.some((account) => account.id === accountId);
    if (!exists) return yield* new AccountNotFoundError({ accountId });
  }
});

function inScope(state: FakeMailState, scope: ListScope, message: FakeMessage): boolean {
  switch (scope._tag) {
    case "unifiedInbox":
      return mailboxRole(state, message) === "inbox";
    case "mailbox":
      return isInMailbox(message, scope.mailboxId);
    case "flagged": {
      const role = mailboxRole(state, message) ?? "other";
      return (
        message.summary.isFlagged &&
        !HIDDEN_FROM_FLAGGED_AND_UNREAD.has(role) &&
        matchesAccount(message, scope.accountId)
      );
    }
    case "unread": {
      const role = mailboxRole(state, message) ?? "other";
      return (
        !message.summary.isRead &&
        !HIDDEN_FROM_FLAGGED_AND_UNREAD.has(role) &&
        matchesAccount(message, scope.accountId)
      );
    }
  }
}

function matchesQuery(message: FakeMessage, query: string, fields: ReadonlyArray<SearchField>) {
  const needle = query.toLowerCase();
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
        return message.text.toLowerCase().includes(needle);
    }
  });
}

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

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;

  const findOrFail = Effect.fn("MailStoreFake.findOrFail")(function* (ref: MessageRef) {
    const message = findMessage(yield* data.read, ref);
    if (message === undefined) return yield* new MessageNotFoundError({ messageKey: ref.key });
    return message;
  });

  return MailStore.MailStore.of({
    access: Effect.succeed({ _tag: "readable" }),
    listAccounts: Effect.map(data.read, (state) => state.accounts),
    listMailboxes: Effect.map(data.read, withCounts),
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
    getConversation: Effect.fn("MailStoreFake.getConversation")(function* (input) {
      const state = yield* data.read;
      const messages: Array<MessageSummary> = [];
      for (const message of state.messages.values()) {
        if (message.summary.conversationId === input.conversationId) messages.push(message.summary);
      }
      messages.sort((left, right) => (left.receivedAt < right.receivedAt ? -1 : 1));
      return { conversationId: input.conversationId, messages };
    }),
    getMessageDetail: Effect.fn("MailStoreFake.getMessageDetail")(function* (ref) {
      const message = yield* findOrFail(ref);
      return {
        summary: message.summary,
        sentAt: message.sentAt,
        to: message.to,
        cc: message.cc,
        bcc: [],
        replyTo: message.replyTo,
        replyHeaders: message.replyHeaders,
        body: { html: message.html, text: message.text },
        attachments: message.attachments.map((attachment) => attachment.meta),
      };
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
            /^Import(-\d+)?$/.test(mailbox.path[0] ?? "") &&
            [...state.messages.values()].some(
              (message) => message.summary.mailboxId === mailbox.id,
            ),
        );
        return imported === undefined ? Option.none() : Option.some(imported.path);
      },
    ),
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
