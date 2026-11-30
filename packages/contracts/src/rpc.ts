import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { MessageActionInput, MessageActionResult } from "./actions.ts";
import { AttachmentId } from "./baseSchemas.ts";
import { MailChange } from "./changes.ts";
import { EngineStatus } from "./engine.ts";
import {
  AccountNotFoundError,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  DraftInvalidError,
  InvalidCursorError,
  MailboxNotFoundError,
  MailControllerUnavailableError,
  MailStoreUnavailableError,
  MessageNotFoundError,
  SendNotFoundError,
} from "./errors.ts";
import {
  Conversation,
  ConversationInput,
  ConversationPage,
  ListConversationsInput,
  ListMessagesInput,
  MessagePage,
  ScopeCounts,
  SearchConversationsInput,
  SearchMessagesInput,
} from "./listing.ts";
import {
  Account,
  AttachmentContent,
  Mailbox,
  MessageDetail,
  MessageDetailInput,
  MessageRef,
} from "./mail.ts";
import { SendMessageInput, SendStatus, SubscribeSendStatusInput } from "./send.ts";

export const MAIL_METHODS = {
  engineGetStatus: "engine.getStatus",
  engineSubscribeStatus: "engine.subscribeStatus",
  engineStartMail: "engine.startMail",
  accountsList: "accounts.list",
  mailboxesList: "mailboxes.list",
  messagesList: "messages.list",
  messagesCounts: "messages.counts",
  messagesSearch: "messages.search",
  messagesConversation: "messages.conversation",
  messagesDetail: "messages.detail",
  messagesAttachment: "messages.attachment",
  messagesAct: "messages.act",
  sendSubmit: "send.submit",
  sendSubscribeStatus: "send.subscribeStatus",
  changesSubscribe: "changes.subscribe",
  conversationsList: "conversations.list",
  conversationsSearch: "conversations.search",
} as const;

export const EngineGetStatusRpc = Rpc.make(MAIL_METHODS.engineGetStatus, {
  payload: Schema.Struct({}),
  success: EngineStatus,
});

/** Emits the current status, then each change. */
export const EngineSubscribeStatusRpc = Rpc.make(MAIL_METHODS.engineSubscribeStatus, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  stream: true,
});

/** Starts Mail hidden and in the background when it is not running. Never shows or activates it. */
export const EngineStartMailRpc = Rpc.make(MAIL_METHODS.engineStartMail, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  error: MailControllerUnavailableError,
});

export const AccountsListRpc = Rpc.make(MAIL_METHODS.accountsList, {
  payload: Schema.Struct({}),
  success: Schema.Array(Account),
  error: MailStoreUnavailableError,
});

export const MailboxesListRpc = Rpc.make(MAIL_METHODS.mailboxesList, {
  payload: Schema.Struct({}),
  success: Schema.Array(Mailbox),
  error: MailStoreUnavailableError,
});

export const MessagesListRpc = Rpc.make(MAIL_METHODS.messagesList, {
  payload: ListMessagesInput,
  success: MessagePage,
  error: Schema.Union([
    MailStoreUnavailableError,
    MailboxNotFoundError,
    AccountNotFoundError,
    InvalidCursorError,
  ]),
});

export const MessagesCountsRpc = Rpc.make(MAIL_METHODS.messagesCounts, {
  payload: Schema.Struct({}),
  success: ScopeCounts,
  error: MailStoreUnavailableError,
});

export const MessagesSearchRpc = Rpc.make(MAIL_METHODS.messagesSearch, {
  payload: SearchMessagesInput,
  success: MessagePage,
  error: Schema.Union([
    MailStoreUnavailableError,
    MailboxNotFoundError,
    AccountNotFoundError,
    InvalidCursorError,
  ]),
});

const LIST_ERRORS = Schema.Union([
  MailStoreUnavailableError,
  MailboxNotFoundError,
  AccountNotFoundError,
  InvalidCursorError,
]);

/** One row per conversation, newest first, paged by cursor like `messages.list`. */
export const ConversationsListRpc = Rpc.make(MAIL_METHODS.conversationsList, {
  payload: ListConversationsInput,
  success: ConversationPage,
  error: LIST_ERRORS,
});

/** Search grouped into conversations, narrowed in the store by its filters. */
export const ConversationsSearchRpc = Rpc.make(MAIL_METHODS.conversationsSearch, {
  payload: SearchConversationsInput,
  success: ConversationPage,
  error: LIST_ERRORS,
});

export const MessagesConversationRpc = Rpc.make(MAIL_METHODS.messagesConversation, {
  payload: ConversationInput,
  success: Conversation,
  error: MailStoreUnavailableError,
});

export const MessagesDetailRpc = Rpc.make(MAIL_METHODS.messagesDetail, {
  payload: MessageDetailInput,
  success: MessageDetail,
  error: Schema.Union([MailStoreUnavailableError, MessageNotFoundError]),
});

export const MessagesAttachmentRpc = Rpc.make(MAIL_METHODS.messagesAttachment, {
  payload: Schema.Struct({ message: MessageRef, attachmentId: AttachmentId }),
  success: AttachmentContent,
  error: Schema.Union([
    MailStoreUnavailableError,
    MessageNotFoundError,
    AttachmentNotFoundError,
    AttachmentNotDownloadedError,
  ]),
});

export const MessagesActRpc = Rpc.make(MAIL_METHODS.messagesAct, {
  payload: MessageActionInput,
  success: MessageActionResult,
  error: Schema.Union([
    MailStoreUnavailableError,
    MailControllerUnavailableError,
    MailboxNotFoundError,
  ]),
});

/** Accepts a draft and returns at once; follow it with `send.subscribeStatus`. Same id, same send. */
export const SendSubmitRpc = Rpc.make(MAIL_METHODS.sendSubmit, {
  payload: SendMessageInput,
  success: SendStatus,
  error: Schema.Union([DraftInvalidError, MailControllerUnavailableError]),
});

/** Emits the current status, then each change, and ends once the send reaches a finished state. */
export const SendSubscribeStatusRpc = Rpc.make(MAIL_METHODS.sendSubscribeStatus, {
  payload: SubscribeSendStatusInput,
  success: SendStatus,
  error: SendNotFoundError,
  stream: true,
});

export const ChangesSubscribeRpc = Rpc.make(MAIL_METHODS.changesSubscribe, {
  payload: Schema.Struct({}),
  success: MailChange,
  stream: true,
});

export const MailRpcGroup = RpcGroup.make(
  EngineGetStatusRpc,
  EngineSubscribeStatusRpc,
  EngineStartMailRpc,
  AccountsListRpc,
  MailboxesListRpc,
  MessagesListRpc,
  MessagesCountsRpc,
  MessagesSearchRpc,
  MessagesConversationRpc,
  MessagesDetailRpc,
  MessagesAttachmentRpc,
  MessagesActRpc,
  SendSubmitRpc,
  SendSubscribeStatusRpc,
  ChangesSubscribeRpc,
  ConversationsListRpc,
  ConversationsSearchRpc,
);
