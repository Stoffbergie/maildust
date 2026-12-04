import type {
  MailControllerUnavailableError,
  MailStoreUnavailableError,
  MessageDetail,
  MessageNotFoundError,
  UnsubscribeInput,
  UnsubscribeOutcome,
  UnsubscribeReportPageInput,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

type UnsubscribeError =
  | MailControllerUnavailableError
  | MailStoreUnavailableError
  | MessageNotFoundError;

/**
 * Unsubscribes from a message's list with the method most likely to finish, falling back to the
 * next when one fails: RFC 8058 one-click from the server, an email through the send pipeline, or
 * a web page the desktop client finishes out of sight.
 */
export class Unsubscriber extends Context.Service<
  Unsubscriber,
  {
    /** Without `canSend`, no method that sends an email is tried. */
    readonly run: (
      input: UnsubscribeInput,
      options?: { readonly canSend: boolean },
    ) => Effect.Effect<UnsubscribeOutcome, UnsubscribeError>;
    readonly reportPage: (
      input: UnsubscribeReportPageInput,
    ) => Effect.Effect<UnsubscribeOutcome, UnsubscribeError>;
    /** Fills in when the message's list was unsubscribed, from the ledger. */
    readonly annotate: (detail: MessageDetail) => Effect.Effect<MessageDetail>;
  }
>()("@maildust/server/unsubscribe/Unsubscriber") {}
