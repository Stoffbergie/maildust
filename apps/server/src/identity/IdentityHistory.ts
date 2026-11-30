import type {
  IdentityHistory as IdentityHistoryResult,
  IdentityHistoryInput,
  MailStoreUnavailableError,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * Which of the user's own addresses have been used with each correspondent, learned from the mail
 * already in the store, sent and received, across every account.
 */
export class IdentityHistory extends Context.Service<
  IdentityHistory,
  {
    readonly history: (
      input: IdentityHistoryInput,
    ) => Effect.Effect<IdentityHistoryResult, MailStoreUnavailableError>;
  }
>()("@mailbridge/server/identity/IdentityHistory") {}
