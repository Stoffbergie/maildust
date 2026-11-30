import * as NodeServices from "@effect/platform-node/NodeServices";
import { UnsubscribeMethodKind } from "@mailbridge/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { type LedgerEntry, UnsubscribeLedger } from "./UnsubscribeLedger.ts";

const LEDGER_FILE_NAME = "unsubscribed.json";

const LedgerFile = Schema.Struct({
  lists: Schema.Record(
    Schema.String,
    Schema.Struct({ method: UnsubscribeMethodKind, at: Schema.String }),
  ),
});
const LedgerJson = Schema.fromJsonString(LedgerFile);
const decodeLedger = Schema.decodeUnknownEffect(LedgerJson);
const encodeLedger = Schema.encodeEffect(LedgerJson);

/** Keeps the ledger in Mailbridge's application support folder, next to its search index. */
export const layer = Layer.effect(
  UnsubscribeLedger,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* Config.String("HOME");
    const directory = `${home}/Library/Application Support/Mailbridge`;
    const path = `${directory}/${LEDGER_FILE_NAME}`;
    const loaded = yield* fileSystem.readFileString(path).pipe(
      Effect.flatMap((text) => decodeLedger(text)),
      Effect.map((file) => new Map(Object.entries(file.lists))),
      Effect.orElseSucceed(() => new Map<string, { method: UnsubscribeMethodKind; at: string }>()),
    );
    const entries = yield* Ref.make(loaded);
    const writes = yield* Semaphore.make(1);

    const save = Effect.gen(function* () {
      const lists = Object.fromEntries(yield* Ref.get(entries));
      const text = yield* encodeLedger({ lists });
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text);
      yield* fileSystem.rename(temporary, path);
    }).pipe(
      Effect.catch(() => Effect.logWarning("The unsubscribe ledger could not be saved.")),
      writes.withPermits(1),
    );

    return UnsubscribeLedger.of({
      find: Effect.fn("UnsubscribeLedgerFile.find")(function* (listKey: string) {
        const found = (yield* Ref.get(entries)).get(listKey);
        if (found === undefined) return Option.none<LedgerEntry>();
        return Option.some<LedgerEntry>({ listKey, method: found.method, at: found.at });
      }),
      record: Effect.fn("UnsubscribeLedgerFile.record")(function* (entry: LedgerEntry) {
        yield* Ref.update(entries, (known) =>
          new Map(known).set(entry.listKey, { method: entry.method, at: entry.at }),
        );
        yield* save;
      }),
    });
  }),
).pipe(Layer.provide(NodeServices.layer));
