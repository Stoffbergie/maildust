import type {
  BlockedSenders,
  BlockRefusedError,
  MailStoreUnavailableError,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * The senders the owner blocked: exact addresses in lower case, never a domain and never one of
 * the owner's own addresses. New mail from them that reaches an inbox goes to Trash.
 */
export class BlockList extends Context.Service<
  BlockList,
  {
    readonly list: Effect.Effect<BlockedSenders>;
    /** When each blocked address was blocked, in milliseconds, by address. */
    readonly blockedSince: Effect.Effect<ReadonlyMap<string, number>>;
    readonly add: (
      address: string,
    ) => Effect.Effect<BlockedSenders, BlockRefusedError | MailStoreUnavailableError>;
    readonly remove: (address: string) => Effect.Effect<BlockedSenders>;
  }
>()("@mailbridge/server/blocking/BlockList") {}
