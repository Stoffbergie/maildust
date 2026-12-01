import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as BlockedMail from "./BlockedMail.ts";
import * as BlockListLive from "./BlockListLive.ts";

/** The block list, kept on disk with the real store and in memory with the fake, and its rule. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return BlockedMail.layer.pipe(Layer.provideMerge(BlockListLive.layerMemory));
      case "real":
        return BlockedMail.layer.pipe(Layer.provideMerge(BlockListLive.layerFile));
    }
  }),
);
