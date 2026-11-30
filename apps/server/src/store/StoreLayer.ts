import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerNotAvailable } from "../adapters.ts";
import * as ServerConfig from "../config.ts";
import * as MailStore from "./MailStore.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";
import * as MailStoreFake from "./MailStoreFake.ts";
import * as MailStoreWatcherFake from "./MailStoreWatcherFake.ts";

/** The store reader and change watcher chosen by `ServerConfig.adapters.store`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return Layer.merge(MailStoreFake.layer, MailStoreWatcherFake.layer);
      case "real":
        return Layer.merge(
          layerNotAvailable(MailStore.MailStore, "store"),
          layerNotAvailable(MailStoreWatcher.MailStoreWatcher, "store"),
        );
    }
  }),
);
