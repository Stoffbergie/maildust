import { LocalAccessError } from "@maildust/contracts";

/** Turns the app's own failures into errors a caller can act on, without internal details. */
export function localAccessError(
  error:
    | LocalAccessError
    | { readonly _tag: "MailStoreUnavailableError"; readonly message: string }
    | { readonly _tag: "MailControllerUnavailableError"; readonly message: string },
): LocalAccessError {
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
  }
}
