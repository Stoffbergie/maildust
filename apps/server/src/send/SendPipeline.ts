import type {
  DraftInvalidError,
  MailControllerUnavailableError,
  SendId,
  SendMessageInput,
  SendNotFoundError,
  SendStatus,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** Sends drafts through Apple Mail. Submitting the same send id twice sends once. */
export class SendPipeline extends Context.Service<
  SendPipeline,
  {
    readonly submit: (
      input: SendMessageInput,
    ) => Effect.Effect<SendStatus, DraftInvalidError | MailControllerUnavailableError>;
    /** The current status, then each change, ending after `delivered` or `failed`. */
    readonly statusChanges: (sendId: SendId) => Stream.Stream<SendStatus, SendNotFoundError>;
  }
>()("@mailbridge/server/send/SendPipeline") {}
