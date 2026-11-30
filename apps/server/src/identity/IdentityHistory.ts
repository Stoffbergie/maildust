import type {
  GreetingInput,
  GreetingResult,
  IdentityHistory as IdentityHistoryResult,
  IdentityHistoryInput,
  MailStoreUnavailableError,
  PeopleSearchInput,
  PeopleSearchResult,
  UsuallyIncluded,
  UsuallyIncludedInput,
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
    /** People matching typed text, ranked by who the user writes to most and most recently. */
    readonly searchPeople: (
      input: PeopleSearchInput,
    ) => Effect.Effect<PeopleSearchResult, MailStoreUnavailableError>;
    /** The people usually on messages with a draft's recipients. */
    readonly usuallyIncluded: (
      input: UsuallyIncludedInput,
    ) => Effect.Effect<UsuallyIncluded, MailStoreUnavailableError>;
    /** How the user usually greets a draft's To recipients. */
    readonly greeting: (
      input: GreetingInput,
    ) => Effect.Effect<GreetingResult, MailStoreUnavailableError>;
  }
>()("@mailbridge/server/identity/IdentityHistory") {}
