import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerNotAvailable } from "../adapters.ts";
import * as ServerConfig from "../config.ts";
import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import * as MailStoreFake from "./MailStoreFake.ts";
import * as MailStoreReal from "./MailStoreReal.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";
import * as MailStoreWatcherFake from "./MailStoreWatcherFake.ts";
import * as SearchIndexer from "./SearchIndexer.ts";

const layerReal = Layer.merge(
  MailStoreReal.layer,
  layerNotAvailable(MailStoreWatcher.MailStoreWatcher, "store"),
).pipe(
  Layer.provide(SearchIndexer.layer),
  Layer.provide(MailStoreDatabase.layer),
  Layer.provide(NodeServices.layer),
);

/** The store reader and change watcher chosen by `ServerConfig.adapters.store`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return Layer.merge(MailStoreFake.layer, MailStoreWatcherFake.layer);
      case "real":
        return layerReal;
    }
  }),
);
