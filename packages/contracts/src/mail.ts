import * as Schema from "effect/Schema";

import {
  AccountId,
  Address,
  AttachmentId,
  ConversationId,
  EmailAddress,
  IsoDateTime,
  MailboxId,
  MessageId,
  MessageKey,
  NonNegativeInt,
} from "./baseSchemas.ts";
import { ParcelTracking } from "./parcels.ts";
import { QuickActions } from "./quickActions.ts";
import { UnsubscribeOffer } from "./unsubscribeOffer.ts";

export const AccountKind = Schema.Literals([
  "imap",
  "gmail",
  "icloud",
  "exchange",
  "local",
  "other",
]);
export type AccountKind = typeof AccountKind.Type;

export const Account = Schema.Struct({
  id: AccountId,
  name: Schema.String,
  kind: AccountKind,
  addresses: Schema.Array(EmailAddress),
  /** The sender name mail from this account goes out with, when one is known. */
  fullName: Schema.NullOr(Schema.String),
});
export type Account = typeof Account.Type;

export const MailboxRole = Schema.Literals([
  "inbox",
  "sent",
  "drafts",
  "trash",
  "archive",
  "junk",
  "other",
]);
export type MailboxRole = typeof MailboxRole.Type;

export const Mailbox = Schema.Struct({
  id: MailboxId,
  accountId: AccountId,
  /** Path segments from the account root, such as `["[Gmail]", "All Mail"]`. */
  path: Schema.Array(Schema.String),
  displayName: Schema.String,
  role: MailboxRole,
  unreadCount: NonNegativeInt,
  totalCount: NonNegativeInt,
});
export type Mailbox = typeof Mailbox.Type;

/** Everything needed to find a message again, even after it moved and its id changed. */
export const MessageRef = Schema.Struct({
  id: MessageId,
  key: MessageKey,
  mailboxId: MailboxId,
});
export type MessageRef = typeof MessageRef.Type;

/** A list row. Kept small on purpose: bodies and recipients come from the message detail. */
export const MessageSummary = Schema.Struct({
  id: MessageId,
  key: MessageKey,
  conversationId: ConversationId,
  accountId: AccountId,
  mailboxId: MailboxId,
  subject: Schema.String,
  from: Address,
  receivedAt: IsoDateTime,
  snippet: Schema.String,
  isRead: Schema.Boolean,
  isFlagged: Schema.Boolean,
  hasAttachments: Schema.Boolean,
  /** Other mailboxes this message appears in, such as Gmail labels. */
  labels: Schema.Array(MailboxId),
});
export type MessageSummary = typeof MessageSummary.Type;

export const AttachmentMeta = Schema.Struct({
  id: AttachmentId,
  fileName: Schema.String,
  mimeType: Schema.String,
  size: NonNegativeInt,
  isInline: Schema.Boolean,
  contentId: Schema.NullOr(Schema.String),
  /** False while Mail has the body but has not downloaded this attachment yet. */
  isDownloaded: Schema.Boolean,
});
export type AttachmentMeta = typeof AttachmentMeta.Type;

/** The headers a reply or forward needs to thread correctly. */
export const ReplyHeaders = Schema.Struct({
  messageId: Schema.NullOr(Schema.String),
  inReplyTo: Schema.NullOr(Schema.String),
  references: Schema.Array(Schema.String),
});
export type ReplyHeaders = typeof ReplyHeaders.Type;

/**
 * Remote images in a message's HTML: `blocked` when the server removed some, `allowed` when the
 * client asked for them and they are left in.
 */
export const RemoteImages = Schema.Literals(["none", "blocked", "allowed"]);
export type RemoteImages = typeof RemoteImages.Type;

export const MessageBody = Schema.Struct({
  /**
   * Sanitised by the server: no scripts, no event handlers, and no remote loads other than images
   * when the client asked for them.
   */
  html: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  remoteImages: RemoteImages,
  /** False while Mail has indexed the message but not downloaded its body yet. */
  isDownloaded: Schema.Boolean,
});
export type MessageBody = typeof MessageBody.Type;

export const MessageDetail = Schema.Struct({
  summary: MessageSummary,
  sentAt: Schema.NullOr(IsoDateTime),
  to: Schema.Array(Address),
  cc: Schema.Array(Address),
  bcc: Schema.Array(Address),
  replyTo: Schema.Array(Address),
  replyHeaders: ReplyHeaders,
  body: MessageBody,
  attachments: Schema.Array(AttachmentMeta),
  /** Present when the message offers a way to unsubscribe from its list. */
  unsubscribe: Schema.optionalKey(UnsubscribeOffer),
  /** Present when the message has an unmistakable code to copy or one main button. */
  quickActions: Schema.optionalKey(QuickActions),
  /** Courier tracking numbers in the message, each with its tracking page. */
  parcels: Schema.optionalKey(Schema.Array(ParcelTracking)),
});
export type MessageDetail = typeof MessageDetail.Type;

export const MessageDetailInput = Schema.Struct({
  message: MessageRef,
  /** Leaves remote images in the HTML. Off unless the user asked for this message. */
  allowRemoteImages: Schema.optionalKey(Schema.Boolean),
});
export type MessageDetailInput = typeof MessageDetailInput.Type;

export const AttachmentContent = Schema.Struct({
  id: AttachmentId,
  fileName: Schema.String,
  mimeType: Schema.String,
  data: Schema.Uint8ArrayFromBase64,
});
export type AttachmentContent = typeof AttachmentContent.Type;
