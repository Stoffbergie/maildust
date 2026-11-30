import * as Schema from "effect/Schema";

import { AccountId, Address, EmailAddress, IsoDateTime, SendId } from "./baseSchemas.ts";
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
});
export type Draft = typeof Draft.Type;

export const SendMessageInput = Schema.Struct({
  sendId: SendId,
  draft: Draft,
});
export type SendMessageInput = typeof SendMessageInput.Type;

export const SendFailureReason = Schema.Literals([
  "mailNotRunning",
  "automationDenied",
  "importFailed",
  "rejectedByMail",
  "timedOut",
]);
export type SendFailureReason = typeof SendFailureReason.Type;

export const SendState = Schema.TaggedUnion({
  queued: {},
  building: {},
  handingToMail: {},
  sending: {},
  delivered: { deliveredAt: IsoDateTime },
  failed: { reason: SendFailureReason },
});
export type SendState = typeof SendState.Type;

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
