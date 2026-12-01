import * as Schema from "effect/Schema";

import { AccountId, AttachmentId, MailboxId, MessageKey, SendId } from "./baseSchemas.ts";

export const MailStoreUnavailableReason = Schema.Literals([
  "fullDiskAccessRequired",
  "notFound",
  "unsupportedSchema",
  "unreadable",
]);
export type MailStoreUnavailableReason = typeof MailStoreUnavailableReason.Type;

export class MailStoreUnavailableError extends Schema.TaggedError<MailStoreUnavailableError>()(
  "MailStoreUnavailableError",
  { reason: MailStoreUnavailableReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "fullDiskAccessRequired":
        return "Mailbridge needs Full Disk Access to read your mail.";
      case "notFound":
        return "Apple Mail's data was not found on this Mac.";
      case "unsupportedSchema":
        return "This version of Apple Mail stores mail in a way Mailbridge does not understand yet.";
      case "unreadable":
        return "Apple Mail's data could not be read.";
    }
  }
}
export const isMailStoreUnavailableError = Schema.is(MailStoreUnavailableError);

export class AccountNotFoundError extends Schema.TaggedError<AccountNotFoundError>()(
  "AccountNotFoundError",
  { accountId: AccountId },
) {
  override get message(): string {
    return "That account is no longer in Apple Mail.";
  }
}

export class MailboxNotFoundError extends Schema.TaggedError<MailboxNotFoundError>()(
  "MailboxNotFoundError",
  { mailboxId: MailboxId },
) {
  override get message(): string {
    return "That mailbox no longer exists.";
  }
}

export class MessageNotFoundError extends Schema.TaggedError<MessageNotFoundError>()(
  "MessageNotFoundError",
  { messageKey: MessageKey },
) {
  override get message(): string {
    return "That message is no longer available.";
  }
}

export class AttachmentNotFoundError extends Schema.TaggedError<AttachmentNotFoundError>()(
  "AttachmentNotFoundError",
  { messageKey: MessageKey, attachmentId: AttachmentId },
) {
  override get message(): string {
    return "That attachment is no longer available.";
  }
}

export class AttachmentNotDownloadedError extends Schema.TaggedError<AttachmentNotDownloadedError>()(
  "AttachmentNotDownloadedError",
  { messageKey: MessageKey, attachmentId: AttachmentId },
) {
  override get message(): string {
    return "Apple Mail has not downloaded this attachment yet.";
  }
}

export class InvalidCursorError extends Schema.TaggedError<InvalidCursorError>()(
  "InvalidCursorError",
  {},
) {
  override get message(): string {
    return "The list changed too much to continue from here. Reload it.";
  }
}

export const MailControllerUnavailableReason = Schema.Literals([
  "mailNotRunning",
  "automationDenied",
  "timedOut",
  "failed",
  "readOnly",
  "mailDidNotQuit",
]);
export type MailControllerUnavailableReason = typeof MailControllerUnavailableReason.Type;

export class MailControllerUnavailableError extends Schema.TaggedError<MailControllerUnavailableError>()(
  "MailControllerUnavailableError",
  { reason: MailControllerUnavailableReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "mailNotRunning":
        return "Apple Mail is not running.";
      case "automationDenied":
        return "Mailbridge is not allowed to control Apple Mail. Allow it in System Settings, Privacy & Security, Automation.";
      case "timedOut":
        return "Apple Mail did not respond in time.";
      case "failed":
        return "Apple Mail could not carry out the request.";
      case "readOnly":
        return "Mailbridge is running read-only, so it does not change mail or send messages.";
      case "mailDidNotQuit":
        return "Apple Mail didn't quit. It may be asking you something.";
    }
  }
}

export const DraftInvalidReason = Schema.Literals([
  "noRecipients",
  "invalidAddress",
  "unknownAccount",
  "senderNotOnAccount",
  "attachmentTooLarge",
]);
export type DraftInvalidReason = typeof DraftInvalidReason.Type;

export class DraftInvalidError extends Schema.TaggedError<DraftInvalidError>()(
  "DraftInvalidError",
  { reason: DraftInvalidReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "noRecipients":
        return "Add at least one recipient.";
      case "invalidAddress":
        return "One of the addresses is not a valid email address.";
      case "unknownAccount":
        return "The sending account is no longer in Apple Mail.";
      case "senderNotOnAccount":
        return "The sending address does not belong to the chosen account.";
      case "attachmentTooLarge":
        return "The attachments are too large to send.";
    }
  }
}

export class SendNotFoundError extends Schema.TaggedError<SendNotFoundError>()(
  "SendNotFoundError",
  { sendId: SendId },
) {
  override get message(): string {
    return "That send is not known to this session.";
  }
}

/** Why a snooze command was not applied: the book could not be saved, or a target is not in an inbox. */
export const SnoozeRefusedReason = Schema.Literals(["notSaved", "notInInbox"]);
export type SnoozeRefusedReason = typeof SnoozeRefusedReason.Type;

export class SnoozeRefusedError extends Schema.TaggedError<SnoozeRefusedError>()(
  "SnoozeRefusedError",
  { reason: SnoozeRefusedReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "notSaved":
        return "The snooze could not be saved.";
      case "notInInbox":
        return "Only mail in an inbox can be snoozed.";
    }
  }
}

/** Why where the inbox starts was not changed: it could not be saved, or it is not a time to use. */
export const InboxStartNotSavedReason = Schema.Literals(["notSaved", "invalid"]);
export type InboxStartNotSavedReason = typeof InboxStartNotSavedReason.Type;

export class InboxStartNotSavedError extends Schema.TaggedError<InboxStartNotSavedError>()(
  "InboxStartNotSavedError",
  { reason: InboxStartNotSavedReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "notSaved":
        return "Where the inbox starts could not be saved.";
      case "invalid":
        return "That is not a time the inbox can start at.";
    }
  }
}
