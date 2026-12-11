import * as Schema from "effect/Schema";

import {
  AccountId,
  Address,
  ConversationId,
  EmailAddress,
  IsoDateTime,
  MessageKey,
  SendId,
} from "./baseSchemas.ts";
import { MessageRef } from "./mail.ts";

export const MAX_DRAFT_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const DraftAttachment = Schema.Struct({
  fileName: Schema.String.check(Schema.isNonEmpty()),
  mimeType: Schema.String.check(Schema.isNonEmpty()),
  data: Schema.Uint8ArrayFromBase64,
});
export type DraftAttachment = typeof DraftAttachment.Type;

export const ReplyKind = Schema.Literals(["reply", "replyAll", "forward"]);
export type ReplyKind = typeof ReplyKind.Type;

/** Threads a reply or forward onto the original, using the headers from its message detail. */
export const ReplyContext = Schema.Struct({
  kind: ReplyKind,
  original: MessageRef,
  inReplyTo: Schema.NullOr(Schema.String),
  references: Schema.Array(Schema.String),
});
export type ReplyContext = typeof ReplyContext.Type;

export const Draft = Schema.Struct({
  accountId: AccountId,
  fromAddress: EmailAddress,
  to: Schema.Array(Address),
  cc: Schema.Array(Address),
  bcc: Schema.Array(Address),
  subject: Schema.String,
  html: Schema.NullOr(Schema.String),
  text: Schema.String,
  attachments: Schema.Array(DraftAttachment),
  replyContext: Schema.NullOr(ReplyContext),
  /** Optional RFC 5546 `METHOD:REPLY` iCalendar payload for an inline invite RSVP. */
  calendarReply: Schema.optionalKey(Schema.String),
});
export type Draft = typeof Draft.Type;

export const SendMessageInput = Schema.Struct({
  sendId: SendId,
  draft: Draft,
  /** When set, brings the conversation back to Inbox at this time if nobody replies. */
  remindAt: Schema.optionalKey(IsoDateTime),
  conversationId: Schema.optionalKey(ConversationId),
  existingKeys: Schema.optionalKey(Schema.Array(MessageKey)),
});
export type SendMessageInput = typeof SendMessageInput.Type;

export const SendFailureReason = Schema.Literals([
  "mailNotRunning",
  "automationDenied",
  "importFailed",
  "rejectedByMail",
  "timedOut",
  "readOnly",
  "lostTrack",
]);
export type SendFailureReason = typeof SendFailureReason.Type;

/**
 * Where a send is. `accepted` means Mail took the message and is sending it; clients can call it
 * sent. `delivered` follows once its copy appears in the account's Sent mailbox, and
 * `unconfirmed` once Mail accepted it but that copy did not appear in time.
 *
 * The two failures differ in what a retry risks: after `failed` the message definitely did not
 * go out, after `uncertain` it may have, so a retry could send it twice.
 */
export const SendState = Schema.TaggedUnion({
  queued: {},
  building: {},
  handingToMail: {},
  sending: {},
  accepted: { acceptedAt: IsoDateTime, messageKey: Schema.optionalKey(MessageKey) },
  delivered: { deliveredAt: IsoDateTime, messageKey: Schema.optionalKey(MessageKey) },
  unconfirmed: { acceptedAt: IsoDateTime },
  failed: { reason: SendFailureReason },
  uncertain: { reason: SendFailureReason },
});
export type SendState = typeof SendState.Type;

const FINISHED_SEND_STATES: ReadonlySet<SendState["_tag"]> = new Set([
  "delivered",
  "unconfirmed",
  "failed",
  "uncertain",
]);

/** Whether a send has reached a state it never leaves. */
export function isFinishedSendState(state: SendState): boolean {
  return FINISHED_SEND_STATES.has(state._tag);
}

export const SendStatus = Schema.Struct({
  sendId: SendId,
  state: SendState,
  updatedAt: IsoDateTime,
});
export type SendStatus = typeof SendStatus.Type;

export const SubscribeSendStatusInput = Schema.Struct({
  sendId: SendId,
});
export type SubscribeSendStatusInput = typeof SubscribeSendStatusInput.Type;

export const MAX_SCHEDULED_SENDS = 100;

/** The original composer text and folded quote, so reopening a scheduled send never duplicates signatures. */
export const ScheduledQuoted = Schema.Struct({
  author: Schema.optionalKey(Schema.String),
  partial: Schema.optionalKey(Schema.Boolean),
  header: Schema.String,
  html: Schema.String,
  text: Schema.String,
});
export type ScheduledQuoted = typeof ScheduledQuoted.Type;

export const ScheduledComposerState = Schema.Struct({
  html: Schema.String,
  text: Schema.String,
  quoted: Schema.NullOr(ScheduledQuoted),
});
export type ScheduledComposerState = typeof ScheduledComposerState.Type;

/** A draft held on the server to be handed to Mail at `sendAt`. */
export const ScheduledSend = Schema.Struct({
  id: SendId,
  sendAt: IsoDateTime,
  createdAt: IsoDateTime,
  draft: Draft,
  composer: Schema.optionalKey(ScheduledComposerState),
  conversationId: Schema.NullOr(ConversationId),
  existingKeys: Schema.Array(MessageKey),
  remindAt: Schema.optionalKey(IsoDateTime),
  /** Set when a scheduled send failed to go out; never auto-retried, kept so the owner can reopen it. */
  failure: Schema.optionalKey(Schema.String),
});
export type ScheduledSend = typeof ScheduledSend.Type;

export const ScheduleSendInput = Schema.Struct({
  id: SendId,
  sendAt: IsoDateTime,
  draft: Draft,
  composer: Schema.optionalKey(ScheduledComposerState),
  conversationId: Schema.NullOr(ConversationId),
  existingKeys: Schema.optionalKey(Schema.Array(MessageKey)),
  remindAt: Schema.optionalKey(IsoDateTime),
});
export type ScheduleSendInput = typeof ScheduleSendInput.Type;

export const ScheduledSendList = Schema.Struct({
  scheduled: Schema.Array(ScheduledSend),
});
export type ScheduledSendList = typeof ScheduledSendList.Type;

export const CancelScheduledSendInput = Schema.Struct({
  id: SendId,
});
export type CancelScheduledSendInput = typeof CancelScheduledSendInput.Type;

export const CancelScheduledSendResult = Schema.Struct({
  cancelled: Schema.Boolean,
  item: Schema.NullOr(ScheduledSend),
});
export type CancelScheduledSendResult = typeof CancelScheduledSendResult.Type;

export class ScheduledSendRefusedError extends Schema.TaggedError<ScheduledSendRefusedError>()(
  "ScheduledSendRefusedError",
  {
    reason: Schema.Literals(["pastTime", "remindBeforeSend", "queueFull", "notSaved"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "pastTime":
        return "Choose a send time in the future.";
      case "remindBeforeSend":
        return "Choose a follow-up time after the scheduled send time.";
      case "queueFull":
        return `Up to ${MAX_SCHEDULED_SENDS} messages can be scheduled at once.`;
      case "notSaved":
        return "Maildust could not save the scheduled message.";
    }
  }
}
