import * as Schema from "effect/Schema";

import {
  AccountId,
  Address,
  ConversationId,
  EmailAddress,
  IsoDateTime,
  MailboxId,
  MessageCursor,
  MessageId,
  MessageKey,
  NonNegativeInt,
} from "./baseSchemas.ts";
import { MessageSummary } from "./mail.ts";
import { SnoozeMark } from "./snooze.ts";

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export const PageSize = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PAGE_SIZE }));

/** The mailbox roles every account has, which a list can show across accounts. */
export const PlaceRole = Schema.Literals(["inbox", "sent", "drafts", "archive", "trash", "junk"]);
export type PlaceRole = typeof PlaceRole.Type;

/**
 * What a message list shows. Account filters are optional; omitted means every account. A place
 * is every mailbox with one role, such as every Sent mailbox; `unifiedInbox` is the Inbox place.
 */
export const ListScope = Schema.TaggedUnion({
  unifiedInbox: {},
  place: { role: PlaceRole, accountId: Schema.optionalKey(AccountId) },
  mailbox: { mailboxId: MailboxId },
  flagged: { accountId: Schema.optionalKey(AccountId) },
  unread: { accountId: Schema.optionalKey(AccountId) },
  /** Inbox conversations Maildust is holding back until their time, soonest first. */
  snoozed: { accountId: Schema.optionalKey(AccountId) },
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
  /** The list it is opened from. Only a trash list shows the conversation's trashed messages. */
  scope: Schema.optionalKey(ListScope),
});
export type ConversationInput = typeof ConversationInput.Type;

/** Oldest first, across every mailbox the conversation touches. */
export const Conversation = Schema.Struct({
  conversationId: ConversationId,
  messages: Schema.Array(MessageSummary),
});
export type Conversation = typeof Conversation.Type;

/**
 * How many messages the Flagged and Unread lists hold, counted the way those lists filter, how
 * many conversations the unified inbox shows and how many are snoozed, with the soonest wake.
 */
export const ScopeCounts = Schema.Struct({
  flagged: NonNegativeInt,
  unread: NonNegativeInt,
  inbox: NonNegativeInt,
  snoozed: NonNegativeInt,
  nextWakeAt: Schema.NullOr(IsoDateTime),
});
export type ScopeCounts = typeof ScopeCounts.Type;

/** How many conversations the unified inbox shows as unread, across every account and in each. */
export const InboxUnreadCount = Schema.Struct({
  conversations: NonNegativeInt,
  accounts: Schema.Record(AccountId, NonNegativeInt),
});
export type InboxUnreadCount = typeof InboxUnreadCount.Type;
/** The most messages of one conversation a list row carries. */
export const MAX_CONVERSATION_MEMBERS = 200;

/** One message of a conversation inside a list's scope: what an action on the row needs. */
export const ConversationMember = Schema.Struct({
  id: MessageId,
  key: MessageKey,
  mailboxId: MailboxId,
  labels: Schema.Array(MailboxId),
  isRead: Schema.Boolean,
  isFlagged: Schema.Boolean,
});
export type ConversationMember = typeof ConversationMember.Type;

/**
 * A list row: one conversation by Mail's own conversation id, counted only over its messages
 * inside the list's scope. `latest` is the newest of those and places the row in the list.
 */
export const ConversationSummary = Schema.Struct({
  conversationId: ConversationId,
  latest: MessageSummary,
  messageCount: NonNegativeInt,
  unreadCount: NonNegativeInt,
  isFlagged: Schema.Boolean,
  hasAttachments: Schema.Boolean,
  /** Distinct senders, newest first, at most four. */
  participants: Schema.Array(Address),
  /** The messages in scope, newest first, at most `MAX_CONVERSATION_MEMBERS`. */
  members: Schema.Array(ConversationMember),
  /** Who the newest message went to, at most four. Set only in Sent and Drafts. */
  recipients: Schema.optionalKey(Schema.Array(Address)),
  /** Set while the conversation is snoozed, and once back until it is opened or acted on. */
  snooze: Schema.optionalKey(SnoozeMark),
  /** When the user settled it in Maildust. Set only in Settled, which it orders. */
  settledAt: Schema.optionalKey(IsoDateTime),
});
export type ConversationSummary = typeof ConversationSummary.Type;

/** Newest conversation first. Pass `nextCursor` back to read the following page. */
export const ConversationPage = Schema.Struct({
  conversations: Schema.Array(ConversationSummary),
  nextCursor: Schema.NullOr(MessageCursor),
});
export type ConversationPage = typeof ConversationPage.Type;

export const ListConversationsInput = Schema.Struct({
  scope: ListScope,
  cursor: Schema.optionalKey(MessageCursor),
  limit: Schema.optionalKey(PageSize),
});
export type ListConversationsInput = typeof ListConversationsInput.Type;

/** Narrows a search in the store. Every filter given must hold; senders match any one of them. */
export const SearchFilters = Schema.Struct({
  senders: Schema.optionalKey(Schema.Array(EmailAddress)),
  accountId: Schema.optionalKey(AccountId),
  hasAttachment: Schema.optionalKey(Schema.Boolean),
  unread: Schema.optionalKey(Schema.Boolean),
  automated: Schema.optionalKey(Schema.Boolean),
  receivedAfter: Schema.optionalKey(IsoDateTime),
  receivedBefore: Schema.optionalKey(IsoDateTime),
});
export type SearchFilters = typeof SearchFilters.Type;

/** Conversations with a matching message, each grouped over its matching messages only. */
export const SearchConversationsInput = Schema.Struct({
  query: Schema.String,
  /** Omitted means subject, sender and body. */
  fields: Schema.optionalKey(Schema.Array(SearchField)),
  /** Omitted means every mailbox. */
  scope: Schema.optionalKey(ListScope),
  filters: Schema.optionalKey(SearchFilters),
  cursor: Schema.optionalKey(MessageCursor),
  limit: Schema.optionalKey(PageSize),
});
export type SearchConversationsInput = typeof SearchConversationsInput.Type;
