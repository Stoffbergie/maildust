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
    /**
     * `stillWanted` is checked once Mail's turn has come, just before each move script runs;
     * when it answers false nothing is moved and those messages fail as `notFound`.
     */
    readonly apply: (
      input: MessageActionInput,
      options?: { readonly stillWanted?: Effect.Effect<boolean> },
    ) => Effect.Effect<
      MessageActionResult,
      MailControllerUnavailableError | MailboxNotFoundError | MailStoreUnavailableError
    >;
  }
>()("@mailbridge/server/controller/MailController") {}
