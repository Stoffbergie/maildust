import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { MessageActionInput, MessageActionResult } from "./actions.ts";
import {
  BlockListNotSavedError,
  BlockRefusedError,
  BlockSenderInput,
  BlockSenderResult,
  BlockedSenders,
} from "./blocking.ts";
import { AttachmentId } from "./baseSchemas.ts";
import { MailChange } from "./changes.ts";
import { EngineStatus, MailMemoryReclaimResult } from "./engine.ts";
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
  SnoozeRefusedError,
  InboxStartNotSavedError,
} from "./errors.ts";
import { InboxStart, SetInboxStartInput } from "./inboxStart.ts";
import {
  PublishThemeInput,
  SelectThemeInput,
  SetThemeModeInput,
  ThemeRefusedError,
  ThemeState,
} from "./theme.ts";
import {
  CreatedLocalConnection,
  CreateLocalConnectionInput,
  LocalActivity,
  LocalConnection,
  LocalConnectionNotFoundError,
  LocalConnections,
  LocalConnectionsNotSavedError,
  LocalDraftReport,
  LocalDraftRequest,
  RevokeLocalConnectionInput,
  UpdateLocalConnectionInput,
} from "./localAccess.ts";
import {
  Conversation,
  ConversationInput,
  InboxUnreadCount,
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
  MessageSummary,
} from "./mail.ts";
import {
  CancelScheduledSendInput,
  CancelScheduledSendResult,
  ScheduleSendInput,
  ScheduledSend,
  ScheduledSendList,
  ScheduledSendRefusedError,
  SendMessageInput,
  SendStatus,
  SubscribeSendStatusInput,
} from "./send.ts";
import { IdentityHistory, IdentityHistoryInput } from "./identity.ts";
import {
  GreetingInput,
  GreetingResult,
  PeopleSearchInput,
  PeopleSearchResult,
  UsuallyIncluded,
  UsuallyIncludedInput,
} from "./people.ts";
import { NotificationSettings, NotificationSettingsInput } from "./notifications.ts";
import { SignaturesResult } from "./signatures.ts";
import { SnoozeInput } from "./snooze.ts";
import { SenderSweep, SenderSweepInput } from "./sweep.ts";
import { UnsubscribeInput, UnsubscribeOutcome, UnsubscribeReportPageInput } from "./unsubscribe.ts";

export const MAIL_METHODS = {
  engineGetStatus: "engine.getStatus",
  engineSubscribeStatus: "engine.subscribeStatus",
  engineStartMail: "engine.startMail",
  engineShowMail: "engine.showMail",
  engineHideMail: "engine.hideMail",
  engineRestartMail: "engine.restartMail",
  engineReclaimMailMemory: "engine.reclaimMailMemory",
  engineSetUiBusy: "engine.setUiBusy",
  engineCheckMail: "engine.checkMail",
  accountsList: "accounts.list",
  mailboxesList: "mailboxes.list",
  messagesList: "messages.list",
  messagesCounts: "messages.counts",
  messagesInboxUnread: "messages.inboxUnread",
  messagesSearch: "messages.search",
  messagesConversation: "messages.conversation",
  messagesDetail: "messages.detail",
  messagesSummaries: "messages.summaries",
  messagesAttachment: "messages.attachment",
  messagesAct: "messages.act",
  sendSubmit: "send.submit",
  sendSubscribeStatus: "send.subscribeStatus",
  sendSchedule: "send.schedule",
  sendScheduledList: "send.scheduledList",
  sendScheduledCancel: "send.scheduledCancel",
  sendScheduledSubscribe: "send.scheduledSubscribe",
  changesSubscribe: "changes.subscribe",
  identityHistory: "identity.history",
  unsubscribeRun: "unsubscribe.run",
  unsubscribeReportPage: "unsubscribe.reportPage",
  peopleSearch: "people.search",
  peopleUsuallyIncluded: "people.usuallyIncluded",
  peopleGreeting: "people.greeting",
  signaturesList: "signatures.list",
  sweepFindSender: "sweep.findSender",
  conversationsList: "conversations.list",
  conversationsSearch: "conversations.search",
  notificationsSettings: "notifications.settings",
  blockedList: "blocked.list",
  blockedAdd: "blocked.add",
  blockedRemove: "blocked.remove",
  snoozeApply: "snooze.apply",
  inboxStartGet: "inboxStart.get",
  inboxStartSet: "inboxStart.set",
  themesList: "themes.list",
  themesSubscribe: "themes.subscribe",
  themesSelect: "themes.select",
  themesSetAppearance: "themes.setAppearance",
  themesPublish: "themes.publish",
  localAccessList: "localAccess.list",
  localAccessCreate: "localAccess.create",
  localAccessUpdate: "localAccess.update",
  localAccessRevoke: "localAccess.revoke",
  localAccessDrafts: "localAccess.drafts",
  localAccessDraftReport: "localAccess.draftReport",
  localAccessActivity: "localAccess.activity",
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

/**
 * Starts Mail in the background with no Dock icon when it is not running; a running Mail is left
 * as it is. Never shows or activates it.
 */
export const EngineStartMailRpc = Rpc.make(MAIL_METHODS.engineStartMail, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  error: MailControllerUnavailableError,
});

/** Brings Mail back as a normal app, in front, with its Dock icon and window. */
export const EngineShowMailRpc = Rpc.make(MAIL_METHODS.engineShowMail, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  error: MailControllerUnavailableError,
});

/**
 * Puts a Mail running as a normal app back in the background with no Dock icon: quits it politely,
 * waits for it to exit and starts it again quietly. A Mail already quiet or not running is left
 * as it is.
 */
export const EngineHideMailRpc = Rpc.make(MAIL_METHODS.engineHideMail, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  error: MailControllerUnavailableError,
});

/**
 * Restarts a running Mail in the background with no Dock icon: quits it politely, waits for it to
 * exit and starts it again quietly. Only run when the person explicitly asks for it.
 */
export const EngineRestartMailRpc = Rpc.make(MAIL_METHODS.engineRestartMail, {
  payload: Schema.Struct({}),
  success: EngineStatus,
  error: MailControllerUnavailableError,
});

/**
 * Reclaims memory from a quiet background Mail when idle and above its footprint ceiling.
 * Closes lingering viewer windows first, and politely restarts Mail only when still bloated.
 */
export const EngineReclaimMailMemoryRpc = Rpc.make(MAIL_METHODS.engineReclaimMailMemory, {
  payload: Schema.Struct({}),
  success: MailMemoryReclaimResult,
});

/** Reports whether active UI work (compose, sends, prompts) blocks background Mail maintenance. */
export const EngineSetUiBusyRpc = Rpc.make(MAIL_METHODS.engineSetUiBusy, {
  payload: Schema.Struct({ busy: Schema.Boolean }),
  success: Schema.Void,
});

/** Asks a running Mail to check every account for new mail now. Never starts or shows Mail. */
export const EngineCheckMailRpc = Rpc.make(MAIL_METHODS.engineCheckMail, {
  payload: Schema.Struct({}),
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

/** For the Dock badge: unread conversations in the unified inbox, not every unread message. */
export const MessagesInboxUnreadRpc = Rpc.make(MAIL_METHODS.messagesInboxUnread, {
  payload: Schema.Struct({}),
  success: InboxUnreadCount,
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

export const MessagesSummariesRpc = Rpc.make(MAIL_METHODS.messagesSummaries, {
  payload: Schema.Struct({
    messages: Schema.Array(MessageRef).check(Schema.isMaxLength(500)),
  }),
  success: Schema.Array(Schema.NullOr(MessageSummary)),
  error: MailStoreUnavailableError,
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

/** Saves a message to send automatically at `sendAt`. */
export const SendScheduleRpc = Rpc.make(MAIL_METHODS.sendSchedule, {
  payload: ScheduleSendInput,
  success: ScheduledSend,
  error: Schema.Union([DraftInvalidError, ScheduledSendRefusedError]),
});

/** Every scheduled send currently waiting on the server, soonest first. */
export const SendScheduledListRpc = Rpc.make(MAIL_METHODS.sendScheduledList, {
  payload: Schema.Struct({}),
  success: ScheduledSendList,
});

/** Cancels a scheduled send if it has not been handed to Mail yet, returning the cancelled draft. */
export const SendScheduledCancelRpc = Rpc.make(MAIL_METHODS.sendScheduledCancel, {
  payload: CancelScheduledSendInput,
  success: CancelScheduledSendResult,
  error: ScheduledSendRefusedError,
});

/** Emits the current scheduled sends, then every change as sends are scheduled, cancelled, or sent. */
export const SendScheduledSubscribeRpc = Rpc.make(MAIL_METHODS.sendScheduledSubscribe, {
  payload: Schema.Struct({}),
  success: ScheduledSendList,
  stream: true,
});

export const ChangesSubscribeRpc = Rpc.make(MAIL_METHODS.changesSubscribe, {
  payload: Schema.Struct({}),
  success: MailChange,
  stream: true,
});

/**
 * For each address, which of the user's own addresses have been used with that person, how often
 * and how recently, and which they write to. Answers from memory, fast enough for every keystroke.
 */
export const IdentityHistoryRpc = Rpc.make(MAIL_METHODS.identityHistory, {
  payload: IdentityHistoryInput,
  success: IdentityHistory,
  error: MailStoreUnavailableError,
});

/**
 * Unsubscribes from the list a message came from, trying each offered method in turn. Repeating it
 * for a list already left answers `done` with `alreadyDone` and does nothing.
 */
export const UnsubscribeRunRpc = Rpc.make(MAIL_METHODS.unsubscribeRun, {
  payload: UnsubscribeInput,
  success: UnsubscribeOutcome,
  error: Schema.Union([
    MailControllerUnavailableError,
    MailStoreUnavailableError,
    MessageNotFoundError,
  ]),
});

/** Reports how a `runPage` attempt ended, and continues with the next method when it failed. */
export const UnsubscribeReportPageRpc = Rpc.make(MAIL_METHODS.unsubscribeReportPage, {
  payload: UnsubscribeReportPageInput,
  success: UnsubscribeOutcome,
  error: Schema.Union([
    MailControllerUnavailableError,
    MailStoreUnavailableError,
    MessageNotFoundError,
  ]),
});

/** Recipient suggestions for what was typed, ranked by who the user actually writes to. */
export const PeopleSearchRpc = Rpc.make(MAIL_METHODS.peopleSearch, {
  payload: PeopleSearchInput,
  success: PeopleSearchResult,
  error: MailStoreUnavailableError,
});

/** The people usually on messages with a draft's recipients, to offer adding them. */
export const PeopleUsuallyIncludedRpc = Rpc.make(MAIL_METHODS.peopleUsuallyIncluded, {
  payload: UsuallyIncludedInput,
  success: UsuallyIncluded,
  error: MailStoreUnavailableError,
});

/** The greeting the user has been opening messages to these To recipients with. */
export const PeopleGreetingRpc = Rpc.make(MAIL_METHODS.peopleGreeting, {
  payload: GreetingInput,
  success: GreetingResult,
  error: MailStoreUnavailableError,
});

/** The user's Mail signatures and the one each account puts on new messages. */
export const SignaturesListRpc = Rpc.make(MAIL_METHODS.signaturesList, {
  payload: Schema.Struct({}),
  success: SignaturesResult,
});

/**
 * Every inbox message a message's sender wrote, across accounts: pass them to `messages.act`
 * with `archive` in batches of `MAX_ACTION_MESSAGES`.
 */
export const SweepFindSenderRpc = Rpc.make(MAIL_METHODS.sweepFindSender, {
  payload: SenderSweepInput,
  success: SenderSweep,
  error: Schema.Union([MailStoreUnavailableError, MessageNotFoundError]),
});

/**
 * Whether macOS lets the asking app notify and whether Apple Mail still notifies, read from the
 * system's notification settings without changing them.
 */
export const NotificationsSettingsRpc = Rpc.make(MAIL_METHODS.notificationsSettings, {
  payload: NotificationSettingsInput,
  success: NotificationSettings,
});

/** Every blocked sender. */
export const BlockedListRpc = Rpc.make(MAIL_METHODS.blockedList, {
  payload: Schema.Struct({}),
  success: BlockedSenders,
});

/**
 * Blocks an exact address: new mail from it that reaches an inbox goes to Trash. One of the
 * owner's own addresses is refused. Blocking an address already blocked keeps its first date and
 * answers `added: false`. Nothing changes when the list cannot be saved.
 */
export const BlockedAddRpc = Rpc.make(MAIL_METHODS.blockedAdd, {
  payload: BlockSenderInput,
  success: BlockSenderResult,
  error: Schema.Union([BlockRefusedError, BlockListNotSavedError, MailStoreUnavailableError]),
});

/** Unblocks an address. An address that is not blocked is left as it is. */
export const BlockedRemoveRpc = Rpc.make(MAIL_METHODS.blockedRemove, {
  payload: BlockSenderInput,
  success: BlockedSenders,
  error: BlockListNotSavedError,
});

/**
 * Snoozes conversations, takes a snooze back, wakes them now or makes returned ones ordinary.
 * Snoozing is Maildust's own state: the mail stays in the inbox on the server.
 */
export const SnoozeApplyRpc = Rpc.make(MAIL_METHODS.snoozeApply, {
  payload: SnoozeInput,
  success: Schema.Struct({}),
  error: Schema.Union([MailStoreUnavailableError, SnoozeRefusedError]),
});

/** Where Maildust's inbox starts, whether the day-one question was answered, and the full count. */
export const InboxStartGetRpc = Rpc.make(MAIL_METHODS.inboxStartGet, {
  payload: Schema.Struct({}),
  success: InboxStart,
  error: MailStoreUnavailableError,
});

/** Saves where the inbox starts, then applies it and tells every client. */
export const InboxStartSetRpc = Rpc.make(MAIL_METHODS.inboxStartSet, {
  payload: SetInboxStartInput,
  success: InboxStart,
  error: Schema.Union([MailStoreUnavailableError, InboxStartNotSavedError]),
});

/** Every theme, built in and from the themes folder, and the current choice. */
export const ThemesListRpc = Rpc.make(MAIL_METHODS.themesList, {
  payload: Schema.Struct({}),
  success: ThemeState,
});

/** Emits the themes and the current choice, then each change, whoever made it. */
export const ThemesSubscribeRpc = Rpc.make(MAIL_METHODS.themesSubscribe, {
  payload: Schema.Struct({}),
  success: ThemeState,
  stream: true,
});

/** Makes a theme current, for light, dark or both, in every window at once, and remembers it. */
export const ThemesSelectRpc = Rpc.make(MAIL_METHODS.themesSelect, {
  payload: SelectThemeInput,
  success: ThemeState,
  error: ThemeRefusedError,
});

/** Follows the system's light or dark, or holds the app in one, in every window at once. */
export const ThemesSetAppearanceRpc = Rpc.make(MAIL_METHODS.themesSetAppearance, {
  payload: SetThemeModeInput,
  success: ThemeState,
  error: ThemeRefusedError,
});

/** Writes a theme into the themes folder, or refuses it with the reason, leaving nothing behind. */
export const ThemesPublishRpc = Rpc.make(MAIL_METHODS.themesPublish, {
  payload: PublishThemeInput,
  success: ThemeState,
  error: ThemeRefusedError,
});

/** Every connection MCP clients and the CLI can use, without their tokens. */
export const LocalAccessListRpc = Rpc.make(MAIL_METHODS.localAccessList, {
  payload: Schema.Struct({}),
  success: LocalConnections,
});

/** A new connection, read only with no accounts until the owner picks them. */
export const LocalAccessCreateRpc = Rpc.make(MAIL_METHODS.localAccessCreate, {
  payload: CreateLocalConnectionInput,
  success: CreatedLocalConnection,
  error: LocalConnectionsNotSavedError,
});

/** Renames a connection or changes its accounts and action groups, from its next call on. */
export const LocalAccessUpdateRpc = Rpc.make(MAIL_METHODS.localAccessUpdate, {
  payload: UpdateLocalConnectionInput,
  success: LocalConnection,
  error: Schema.Union([LocalConnectionNotFoundError, LocalConnectionsNotSavedError]),
});

/** Revokes a connection: its token stops working at once. */
export const LocalAccessRevokeRpc = Rpc.make(MAIL_METHODS.localAccessRevoke, {
  payload: RevokeLocalConnectionInput,
  success: LocalConnections,
  error: LocalConnectionsNotSavedError,
});

/** Drafts local connections ask the app's window to open, while the window listens. */
export const LocalAccessDraftsRpc = Rpc.make(MAIL_METHODS.localAccessDrafts, {
  payload: Schema.Struct({}),
  success: LocalDraftRequest,
  stream: true,
});

/** What the window did with a draft it was asked to open. */
export const LocalAccessDraftReportRpc = Rpc.make(MAIL_METHODS.localAccessDraftReport, {
  payload: LocalDraftReport,
  success: Schema.Void,
});

/** Every connection's recent calls, newest first, for the owner. */
export const LocalAccessActivityRpc = Rpc.make(MAIL_METHODS.localAccessActivity, {
  payload: Schema.Struct({}),
  success: LocalActivity,
});

export const MailRpcGroup = RpcGroup.make(
  EngineGetStatusRpc,
  EngineSubscribeStatusRpc,
  EngineStartMailRpc,
  EngineShowMailRpc,
  EngineHideMailRpc,
  EngineRestartMailRpc,
  EngineReclaimMailMemoryRpc,
  EngineSetUiBusyRpc,
  EngineCheckMailRpc,
  AccountsListRpc,
  MailboxesListRpc,
  MessagesListRpc,
  MessagesCountsRpc,
  MessagesInboxUnreadRpc,
  MessagesSearchRpc,
  MessagesConversationRpc,
  MessagesDetailRpc,
  MessagesSummariesRpc,
  MessagesAttachmentRpc,
  MessagesActRpc,
  SendSubmitRpc,
  SendSubscribeStatusRpc,
  SendScheduleRpc,
  SendScheduledListRpc,
  SendScheduledCancelRpc,
  SendScheduledSubscribeRpc,
  ChangesSubscribeRpc,
  IdentityHistoryRpc,
  UnsubscribeRunRpc,
  UnsubscribeReportPageRpc,
  PeopleSearchRpc,
  PeopleUsuallyIncludedRpc,
  PeopleGreetingRpc,
  SignaturesListRpc,
  SweepFindSenderRpc,
  ConversationsListRpc,
  ConversationsSearchRpc,
  NotificationsSettingsRpc,
  BlockedListRpc,
  BlockedAddRpc,
  BlockedRemoveRpc,
  SnoozeApplyRpc,
  InboxStartGetRpc,
  InboxStartSetRpc,
  ThemesListRpc,
  ThemesSubscribeRpc,
  ThemesSelectRpc,
  ThemesSetAppearanceRpc,
  ThemesPublishRpc,
  LocalAccessListRpc,
  LocalAccessCreateRpc,
  LocalAccessUpdateRpc,
  LocalAccessRevokeRpc,
  LocalAccessDraftsRpc,
  LocalAccessDraftReportRpc,
  LocalAccessActivityRpc,
);
