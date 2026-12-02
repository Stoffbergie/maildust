import type {
  MailStoreUnavailableError,
  MessageNotFoundError,
  SenderSweep as SenderSweepResult,
  SenderSweepInput,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** Finds every inbox conversation from one sender, for a single undoable archive. */
export class SenderSweep extends Context.Service<
  SenderSweep,
  {
    readonly find: (
      input: SenderSweepInput,
    ) => Effect.Effect<SenderSweepResult, MailStoreUnavailableError | MessageNotFoundError>;
  }
>()("@maildust/server/sweep/SenderSweep") {}
