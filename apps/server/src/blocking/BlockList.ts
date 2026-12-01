import type {
  BlockedSenders,
  BlockListNotSavedError,
  BlockRefusedError,
  BlockSenderResult,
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
    /** Saves the list first; when saving fails nothing changes and the failure is returned. */
    readonly add: (
      address: string,
    ) => Effect.Effect<
      BlockSenderResult,
      BlockRefusedError | BlockListNotSavedError | MailStoreUnavailableError
    >;
    readonly remove: (address: string) => Effect.Effect<BlockedSenders, BlockListNotSavedError>;
  }
>()("@mailbridge/server/blocking/BlockList") {}
