import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as UnsubscribeLedgerFile from "./UnsubscribeLedgerFile.ts";
import * as UnsubscribeLedgerMemory from "./UnsubscribeLedgerMemory.ts";
import * as UnsubscriberLive from "./UnsubscriberLive.ts";

/** The unsubscriber, remembering lists on disk with the real store and in memory with the fake. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return UnsubscriberLive.layer.pipe(Layer.provide(UnsubscribeLedgerMemory.layer));
      case "real":
        return UnsubscriberLive.layer.pipe(Layer.provide(UnsubscribeLedgerFile.layer));
    }
  }),
);
