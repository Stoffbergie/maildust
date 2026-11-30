import type {
  Account,
  AccountNotFoundError,
  AttachmentContent,
  AttachmentId,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  Conversation,
  ConversationInput,
  InboxUnreadCount,
  ConversationPage,
  InvalidCursorError,
  ListConversationsInput,
  ListMessagesInput,
  Mailbox,
  MailboxNotFoundError,
  MailStoreUnavailableError,
  MessageDetail,
  MessageKey,
  MessageNotFoundError,
  MessagePage,
  MessageRef,
  MessageSummary,
  ScopeCounts,
  SearchConversationsInput,
  SearchIndexStatus,
  SearchMessagesInput,
  StoreAccess,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

type ListError =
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
    ) => Effect.Effect<ConversationPage, ListError>;
    /** Search grouped into conversations, narrowed in the store by its filters. */
    readonly searchConversations: (
      input: SearchConversationsInput,
    ) => Effect.Effect<ConversationPage, ListError>;
    readonly getConversation: (
      input: ConversationInput,
    ) => Effect.Effect<Conversation, MailStoreUnavailableError>;
    readonly countScopes: Effect.Effect<ScopeCounts, MailStoreUnavailableError>;
    readonly countInboxUnread: Effect.Effect<InboxUnreadCount, MailStoreUnavailableError>;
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
  }
>()("@mailbridge/server/store/MailStore") {}
