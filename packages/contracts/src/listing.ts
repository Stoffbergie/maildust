import * as Schema from "effect/Schema";

import {
  AccountId,
  ConversationId,
  MailboxId,
  MessageCursor,
  NonNegativeInt,
} from "./baseSchemas.ts";
import { MessageSummary } from "./mail.ts";

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export const PageSize = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PAGE_SIZE }));

/** What a message list shows. Account filters are optional; omitted means every account. */
export const ListScope = Schema.TaggedUnion({
  unifiedInbox: {},
  mailbox: { mailboxId: MailboxId },
  flagged: { accountId: Schema.optionalKey(AccountId) },
  unread: { accountId: Schema.optionalKey(AccountId) },
});
export type ListScope = typeof ListScope.Type;

/** Newest first. Pass `nextCursor` back to read the following page. */
export const MessagePage = Schema.Struct({
  messages: Schema.Array(MessageSummary),
  nextCursor: Schema.NullOr(MessageCursor),
});
export type MessagePage = typeof MessagePage.Type;

export const ListMessagesInput = Schema.Struct({
  scope: ListScope,
  cursor: Schema.optionalKey(MessageCursor),
  limit: Schema.optionalKey(PageSize),
});
export type ListMessagesInput = typeof ListMessagesInput.Type;

export const SearchField = Schema.Literals(["subject", "sender", "body"]);
export type SearchField = typeof SearchField.Type;

export const SearchMessagesInput = Schema.Struct({
  query: Schema.String.check(Schema.isNonEmpty()),
  /** Omitted means subject, sender and body. */
  fields: Schema.optionalKey(Schema.Array(SearchField)),
  /** Omitted means every mailbox. */
  scope: Schema.optionalKey(ListScope),
  cursor: Schema.optionalKey(MessageCursor),
  limit: Schema.optionalKey(PageSize),
});
export type SearchMessagesInput = typeof SearchMessagesInput.Type;

export const ConversationInput = Schema.Struct({
  conversationId: ConversationId,
});
export type ConversationInput = typeof ConversationInput.Type;

/** Oldest first, across every mailbox the conversation touches. */
export const Conversation = Schema.Struct({
  conversationId: ConversationId,
  messages: Schema.Array(MessageSummary),
});
export type Conversation = typeof Conversation.Type;

/** How many messages the Flagged and Unread lists hold, counted the way those lists filter. */
export const ScopeCounts = Schema.Struct({
  flagged: NonNegativeInt,
  unread: NonNegativeInt,
});
export type ScopeCounts = typeof ScopeCounts.Type;

/** How many conversations in the unified inbox hold an unread message, across every account. */
export const InboxUnreadCount = Schema.Struct({
  conversations: NonNegativeInt,
});
export type InboxUnreadCount = typeof InboxUnreadCount.Type;
