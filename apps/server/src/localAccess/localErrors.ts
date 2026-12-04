import { LocalAccessError } from "@maildust/contracts";

type AppError =
  | LocalAccessError
  | { readonly _tag: "MailStoreUnavailableError"; readonly message: string }
  | { readonly _tag: "MailControllerUnavailableError"; readonly message: string }
  | { readonly _tag: "AccountNotFoundError"; readonly message: string }
  | { readonly _tag: "MailboxNotFoundError"; readonly message: string }
  | { readonly _tag: "InvalidCursorError"; readonly message: string };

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
    case "InvalidCursorError":
      return new LocalAccessError({
        code: "invalid",
        detail: error.message,
        next: "List again from the start.",
      });
  }
}
