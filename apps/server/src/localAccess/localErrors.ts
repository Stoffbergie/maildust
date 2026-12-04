import { LocalAccessError } from "@maildust/contracts";

type AppError =
  | LocalAccessError
  | { readonly _tag: "MailStoreUnavailableError"; readonly message: string }
  | { readonly _tag: "MailControllerUnavailableError"; readonly message: string }
  | { readonly _tag: "AccountNotFoundError"; readonly message: string }
  | { readonly _tag: "MailboxNotFoundError"; readonly message: string }
  | { readonly _tag: "InvalidCursorError"; readonly message: string }
  | { readonly _tag: "MessageNotFoundError"; readonly message: string }
  | { readonly _tag: "AttachmentNotFoundError"; readonly message: string }
  | { readonly _tag: "AttachmentNotDownloadedError"; readonly message: string }
  | { readonly _tag: "BlockListNotSavedError"; readonly message: string }
  | { readonly _tag: "DraftInvalidError"; readonly message: string }
  | { readonly _tag: "SendNotFoundError"; readonly message: string };

/** Turns the app's own failures into errors a caller can act on, without internal details. */
export function localAccessError(error: AppError): LocalAccessError {
  switch (error._tag) {
    case "LocalAccessError":
      return error;
    case "MailStoreUnavailableError":
      return new LocalAccessError({
        code: "unavailable",
        detail: error.message,
        next: "Ask the owner to open Maildust and fix what it shows.",
      });
    case "MailControllerUnavailableError":
      return new LocalAccessError({
        code: "unavailable",
        detail: error.message,
        next: "Ask the owner to check Apple Mail, then try again.",
      });
    case "AccountNotFoundError":
    case "MailboxNotFoundError":
      return new LocalAccessError({
        code: "notFound",
        detail: error.message,
        next: "Call overview for the current accounts and mailboxes.",
      });
    case "MessageNotFoundError":
    case "AttachmentNotFoundError":
      return new LocalAccessError({
        code: "notFound",
        detail: error.message,
        next: "List or search again for a current handle.",
      });
    case "AttachmentNotDownloadedError":
      return new LocalAccessError({
        code: "unavailable",
        detail: error.message,
        next: "Try again once Apple Mail has downloaded it; opening the message in Maildust asks for it.",
      });
    case "DraftInvalidError":
      return new LocalAccessError({
        code: "invalid",
        detail: error.message,
        next: "Fix the message and send again.",
      });
    case "SendNotFoundError":
      return new LocalAccessError({
        code: "notFound",
        detail: error.message,
        next: "Check Sent before sending it again.",
      });
    case "BlockListNotSavedError":
      return new LocalAccessError({
        code: "failed",
        detail: error.message,
        next: "Try again; if it keeps failing, ask the owner to check Maildust.",
      });
    case "InvalidCursorError":
      return new LocalAccessError({
        code: "invalid",
        detail: error.message,
        next: "List again from the start.",
      });
  }
}
