import type { UnsubscribeMethodKind } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

/** A list Mailbridge unsubscribed from. */
export interface LedgerEntry {
  readonly listKey: string;
  readonly method: UnsubscribeMethodKind;
  readonly at: string;
}

/** Remembers which lists were unsubscribed, so the same request is not repeated. */
export class UnsubscribeLedger extends Context.Service<
  UnsubscribeLedger,
  {
    readonly find: (listKey: string) => Effect.Effect<Option.Option<LedgerEntry>>;
    readonly record: (entry: LedgerEntry) => Effect.Effect<void>;
  }
>()("@mailbridge/server/unsubscribe/UnsubscribeLedger") {}
