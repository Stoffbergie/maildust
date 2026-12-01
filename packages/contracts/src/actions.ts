import * as Schema from "effect/Schema";

import { MailboxId } from "./baseSchemas.ts";
import { MessageRef, MessageSummary } from "./mail.ts";

export const MAX_ACTION_MESSAGES = 500;

export const MessageAction = Schema.TaggedUnion({
  markRead: {},
  markUnread: {},
  flag: {},
  unflag: {},
  archive: {},
  trash: {},
  move: { mailboxId: MailboxId },
});
export type MessageAction = typeof MessageAction.Type;

export const MessageActionInput = Schema.Struct({
  action: MessageAction,
  messages: Schema.Array(MessageRef).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_ACTION_MESSAGES),
  ),
  /**
   * Acts only on messages that are in an inbox when Mail carries the action out. A message found
   * anywhere else is left where it is and fails as `notFound`.
   */
  onlyFromInbox: Schema.optionalKey(Schema.Boolean),
});
export type MessageActionInput = typeof MessageActionInput.Type;

/**
 * `noMailbox`: the message's account has no mailbox for the action, such as no Archive or no
 * Trash, and none could be made. Mail was not asked to move it.
 */
export const MessageActionFailureReason = Schema.Literals([
  "notFound",
  "rejected",
  "timedOut",
  "noMailbox",
]);
export type MessageActionFailureReason = typeof MessageActionFailureReason.Type;

/**
 * One outcome per requested message, in request order. `applied.message` is the message as it
 * is now, so an optimistic row can be replaced. It is null when the message left the mailbox
 * and its new copy is not indexed yet; the change stream reports it when it is.
 * `failed.message` is set only when the failure left the message somewhere other than where it
 * was, such as a Gmail archive stopped in Trash: the message as it is now.
 */
export const MessageActionOutcome = Schema.TaggedUnion({
  applied: { ref: MessageRef, message: Schema.NullOr(MessageSummary) },
  failed: {
    ref: MessageRef,
    reason: MessageActionFailureReason,
    message: Schema.optionalKey(MessageSummary),
  },
});
export type MessageActionOutcome = typeof MessageActionOutcome.Type;

export const MessageActionResult = Schema.Struct({
  outcomes: Schema.Array(MessageActionOutcome),
});
export type MessageActionResult = typeof MessageActionResult.Type;
