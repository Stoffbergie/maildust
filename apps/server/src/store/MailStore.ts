import type {
  Account,
  AccountId,
  AccountNotFoundError,
  AttachmentContent,
  AttachmentId,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  Conversation,
  ConversationId,
  ConversationSummary,
  ConversationInput,
  ConversationPage,
  InvalidCursorError,
  IsoDateTime,
  ListConversationsInput,
  ListMessagesInput,
  Mailbox,
  MailboxNotFoundError,
  MailStoreUnavailableError,
  MessageDetail,
  MessageCursor,
  MessageId,
  MessageKey,
  MessageNotFoundError,
  MessagePage,
  MessageRef,
  MessageSummary,
  ListScope,
  ScopeCounts,
  SearchConversationsInput,
  SearchIndexStatus,
  SearchMessagesInput,
  StoreAccess,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

/**
 * Where Maildust's inbox starts, for the lists that depend on it: `receivedSince` keeps an
 * inbox to conversations whose newest inbox message arrived at or after it, and `settledBefore`
 * adds the inboxes' older messages to the Settled place.
 */
export interface InboxStartOptions {
  readonly receivedSince?: IsoDateTime;
  readonly receivedBefore?: IsoDateTime;
  readonly unreadOnly?: boolean;
  readonly settledBefore?: IsoDateTime;
  /** Conversations Settled leaves out because the inbox or Snoozed shows them. */
  readonly settledExcluding?: ReadonlyArray<ConversationId>;
  /** Whether Settled leaves out every conversation with mail in an inbox, as the inbox shows it. */
  readonly settledWithoutInbox?: boolean;
}

/** Whether a conversation row matches the optional time-window and unread filters of a list call. */
export function matchesListFilter(
  row: ConversationSummary,
  options: Pick<InboxStartOptions, "receivedSince" | "receivedBefore" | "unreadOnly">,
): boolean {
  if (options.unreadOnly === true && row.unreadCount === 0) return false;
  const receivedAt = Date.parse(row.latest.receivedAt);
  if (options.receivedSince !== undefined && receivedAt < Date.parse(options.receivedSince)) {
    return false;
  }
  if (options.receivedBefore !== undefined && receivedAt >= Date.parse(options.receivedBefore)) {
    return false;
  }
  return true;
}

/** A conversation with an unread message in an inbox of this account. */
export interface UnreadInInbox {
  readonly conversationId: ConversationId;
  readonly accountId: AccountId;
}

export type ListError =
  | MailStoreUnavailableError
  | MailboxNotFoundError
  | AccountNotFoundError
  | InvalidCursorError;

/**
 * Reads Apple Mail's local store. Read-only: nothing behind this port may write to the store.
 * Lists return summaries only; bodies, recipients and attachments come from the detail calls.
 */
export class MailStore extends Context.Service<
  MailStore,
  {
    readonly access: Effect.Effect<StoreAccess>;
    readonly listAccounts: Effect.Effect<ReadonlyArray<Account>, MailStoreUnavailableError>;
    readonly listMailboxes: Effect.Effect<ReadonlyArray<Mailbox>, MailStoreUnavailableError>;
    readonly listMessages: (input: ListMessagesInput) => Effect.Effect<MessagePage, ListError>;
    readonly searchMessages: (input: SearchMessagesInput) => Effect.Effect<MessagePage, ListError>;
    /** One row per conversation in the scope, by Mail's own conversation id. */
    readonly listConversations: (
      input: ListConversationsInput,
      options?: InboxStartOptions,
    ) => Effect.Effect<ConversationPage, ListError>;
    /**
     * A `listConversations` cursor that goes on after a newest message received at `receivedAt`
     * (epoch milliseconds) with this id; with no id, after everything received at or before it.
     */
    readonly cursorAt: (position: {
      readonly receivedAt: number;
      readonly messageId: MessageId | null;
    }) => MessageCursor;
    /** When the newest message a `listConversations` cursor goes on after was received, in epoch milliseconds. */
    readonly cursorTime: (cursor: MessageCursor) => number | null;
    /** Runs the reads of `effect` against one unchanging state of the store. */
    readonly snapshot: <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | MailStoreUnavailableError, R>;
    /** Conversations with an inbox message that arrived at or after `since`, each once. */
    readonly inboxConversationIdsSince: (
      since: IsoDateTime,
      accountId?: AccountId,
    ) => Effect.Effect<ReadonlyArray<ConversationId>, MailStoreUnavailableError>;
    /** Which of these conversations have an unread inbox message, once per account holding one. */
    readonly inboxUnreadAmong: (
      conversationIds: ReadonlyArray<ConversationId>,
    ) => Effect.Effect<ReadonlyArray<UnreadInInbox>, MailStoreUnavailableError>;
    /** Search grouped into conversations, narrowed in the store by its filters, and to `within` when given. */
    readonly searchConversations: (
      input: SearchConversationsInput,
      within?: ReadonlyArray<MessageId>,
    ) => Effect.Effect<ConversationPage, ListError>;
    readonly getConversation: (
      input: ConversationInput,
    ) => Effect.Effect<Conversation, MailStoreUnavailableError>;
    readonly countScopes: Effect.Effect<
      Pick<ScopeCounts, "flagged" | "unread">,
      MailStoreUnavailableError
    >;
    /** How many conversations the unified inbox, or one account's, holds, each counted once. */
    readonly countInboxConversations: (
      accountId?: AccountId,
    ) => Effect.Effect<number, MailStoreUnavailableError>;
    /** Conversations of the scope with a flagged message there, newest first. */
    readonly flaggedConversationIds: (
      scope: ListScope,
    ) => Effect.Effect<ReadonlyArray<ConversationId>, ListError>;
    /**
     * These conversations as rows of the scope, each over its messages there; empty ones are left
     * out. `settledBefore` and `settledWithoutInbox` shape an archive place the way
     * `listConversations` does.
     */
    readonly conversationsByIds: (
      scope: ListScope,
      conversationIds: ReadonlyArray<ConversationId>,
      options?: Pick<InboxStartOptions, "settledBefore" | "settledWithoutInbox">,
    ) => Effect.Effect<ReadonlyArray<ConversationSummary>, ListError>;
    /**
     * For each group of keys, newest first, the conversations holding the first key found in a
     * visible mailbox; empty when none is found. Follows a conversation across moves and resyncs.
     */
    readonly conversationIdsForKeys: (
      groups: ReadonlyArray<ReadonlyArray<MessageKey>>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<ConversationId>>, MailStoreUnavailableError>;
    /** Every conversation with an unread inbox message, once per account holding one. */
    readonly inboxUnread: Effect.Effect<ReadonlyArray<UnreadInInbox>, MailStoreUnavailableError>;
    readonly searchIndexStatus: Effect.Effect<SearchIndexStatus>;
    readonly getMessageDetail: (
      message: MessageRef,
    ) => Effect.Effect<MessageDetail, MailStoreUnavailableError | MessageNotFoundError>;
    readonly getAttachment: (
      message: MessageRef,
      attachmentId: AttachmentId,
    ) => Effect.Effect<
      AttachmentContent,
      | MailStoreUnavailableError
      | MessageNotFoundError
      | AttachmentNotFoundError
      | AttachmentNotDownloadedError
    >;
    /**
     * Finds the internal folder Apple Mail imported a mailbox into, once it holds a message.
     * These folders are hidden from every list, so this is the only way to see them.
     */
    readonly findImportedMailboxPath: (
      mailboxName: string,
    ) => Effect.Effect<Option.Option<ReadonlyArray<string>>, MailStoreUnavailableError>;
    /** Every copy of a message in a visible mailbox, found by its key alone. */
    readonly findMessagesByKey: (
      key: MessageKey,
    ) => Effect.Effect<ReadonlyArray<MessageSummary>, MailStoreUnavailableError>;
    /** Finds each message by id, falling back to its key when the id went stale after a move. */
    readonly resolveMessages: (
      messages: ReadonlyArray<MessageRef>,
    ) => Effect.Effect<ReadonlyArray<Option.Option<MessageSummary>>, MailStoreUnavailableError>;
    /** The archive path the account's Mailbox Behaviours name, when they name one by path. */
    readonly configuredArchivePath: (accountId: AccountId) => Effect.Effect<string | null>;
  }
>()("@maildust/server/store/MailStore") {}
