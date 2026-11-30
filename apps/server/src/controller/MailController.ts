import type {
  MailboxNotFoundError,
  MailControllerUnavailableError,
  MailStoreUnavailableError,
  MessageActionInput,
  MessageActionResult,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** Carries out actions on messages by driving Apple Mail, never by writing the store. */
export class MailController extends Context.Service<
  MailController,
  {
    readonly apply: (
      input: MessageActionInput,
    ) => Effect.Effect<
      MessageActionResult,
      MailControllerUnavailableError | MailboxNotFoundError | MailStoreUnavailableError
    >;
  }
>()("@mailbridge/server/controller/MailController") {}
