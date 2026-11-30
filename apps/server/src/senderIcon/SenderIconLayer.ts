import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SenderIconsFake from "./SenderIconsFake.ts";
import * as SenderIconsLive from "./SenderIconsLive.ts";

/** Real lookups with the real store, made-up icons with the fake one. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return SenderIconsFake.layer;
      case "real":
        return SenderIconsLive.layer;
    }
  }),
);
