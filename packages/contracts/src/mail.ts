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
import { AttachmentPreview } from "./attachmentPreview.ts";
import { CalendarInvite } from "./invites.ts";
import { ParcelTracking } from "./parcels.ts";
import { QuickActions } from "./quickActions.ts";
import { Deadline } from "./snooze.ts";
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

/** An address Mail itself would send from, with the name mail from it goes out with. */
export const SendingIdentity = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  address: EmailAddress,
});
export type SendingIdentity = typeof SendingIdentity.Type;

export const Account = Schema.Struct({
  id: AccountId,
  name: Schema.String,
  kind: AccountKind,
  /** The addresses Mail sends from for this account, its default first. Never a login name. */
  identities: Schema.Array(SendingIdentity),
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
  /** A cleaner name for the sender in a list, set only when it reads better than `from.name`. */
  fromDisplay: Schema.optionalKey(Schema.String),
  receivedAt: IsoDateTime,
  snippet: Schema.String,
  isRead: Schema.Boolean,
  isFlagged: Schema.Boolean,
  hasAttachments: Schema.Boolean,
  /** Set when the message carries a calendar invite. */
  hasInvite: Schema.optionalKey(Schema.Boolean),
  /** Set when Mail's index marks the message as belonging to a mailing list or automated sender. */
  isAutomated: Schema.optionalKey(Schema.Boolean),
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
  /** What the app can show of the file in the message and the preview; absent for neither. */
  preview: Schema.optionalKey(AttachmentPreview),
});
export type AttachmentMeta = typeof AttachmentMeta.Type;

/** The headers a reply or forward needs to thread correctly. */
export const ReplyHeaders = Schema.Struct({
  messageId: Schema.NullOr(Schema.String),
  inReplyTo: Schema.NullOr(Schema.String),
  references: Schema.Array(Schema.String),
});
export type ReplyHeaders = typeof ReplyHeaders.Type;

export const MessageBody = Schema.Struct({
  /** Sanitised by the server: no scripts and no event handlers. Remote content stays. */
  html: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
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
  /** Present when the message carries a calendar invite that could be read. */
  invite: Schema.optionalKey(CalendarInvite),
  /** Present when the message plainly states a deadline that is still ahead. */
  deadline: Schema.optionalKey(Deadline),
});
export type MessageDetail = typeof MessageDetail.Type;

export const MessageDetailInput = Schema.Struct({
  message: MessageRef,
});
export type MessageDetailInput = typeof MessageDetailInput.Type;

export const AttachmentContent = Schema.Struct({
  id: AttachmentId,
  fileName: Schema.String,
  mimeType: Schema.String,
  data: Schema.Uint8ArrayFromBase64,
});
export type AttachmentContent = typeof AttachmentContent.Type;
