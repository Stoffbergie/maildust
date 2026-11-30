import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { type LedgerEntry, UnsubscribeLedger } from "./UnsubscribeLedger.ts";

/** Keeps the ledger for the life of the process, for the fake mailbox. */
export const layer = Layer.effect(
  UnsubscribeLedger,
  Effect.gen(function* () {
    const entries = yield* Ref.make(new Map<string, LedgerEntry>());
    return UnsubscribeLedger.of({
      find: Effect.fn("UnsubscribeLedgerMemory.find")(function* (listKey: string) {
        const known = yield* Ref.get(entries);
        return Option.fromUndefinedOr(known.get(listKey));
      }),
      record: Effect.fn("UnsubscribeLedgerMemory.record")(function* (entry: LedgerEntry) {
        yield* Ref.update(entries, (known) => new Map(known).set(entry.listKey, entry));
      }),
    });
  }),
);
