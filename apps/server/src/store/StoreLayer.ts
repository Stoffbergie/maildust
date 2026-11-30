import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SenderSweepFake from "../sweep/SenderSweepFake.ts";
import * as SenderSweepReal from "../sweep/SenderSweepReal.ts";
import * as IdentityHistoryFake from "./IdentityHistoryFake.ts";
import * as IdentityHistoryReal from "./IdentityHistoryReal.ts";
import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import * as MailStoreFake from "./MailStoreFake.ts";
import * as MailStoreReal from "./MailStoreReal.ts";
import * as MailStoreWatcherFake from "./MailStoreWatcherFake.ts";
import * as MailStoreWatcherReal from "./MailStoreWatcherReal.ts";
import * as SearchIndexer from "./SearchIndexer.ts";

const layerReal = Layer.merge(IdentityHistoryReal.layer, SenderSweepReal.layer).pipe(
  Layer.provideMerge(Layer.merge(MailStoreReal.layer, MailStoreWatcherReal.layer)),
  Layer.provide(SearchIndexer.layer),
  Layer.provide(MailStoreDatabase.layer),
  Layer.provide(NodeServices.layer),
);

/** The store reader, change watcher and identity history chosen by `ServerConfig.adapters.store`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return Layer.mergeAll(
          MailStoreFake.layer,
          MailStoreWatcherFake.layer,
          IdentityHistoryFake.layer,
          SenderSweepFake.layer,
        );
      case "real":
        return layerReal;
    }
  }),
);
