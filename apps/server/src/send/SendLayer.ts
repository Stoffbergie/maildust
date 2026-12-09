import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SendPipelineReal from "./SendPipelineReal.ts";

/** The send pipeline chosen by `ServerConfig.adapters.send`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.send) {
      case "fake":
        return (yield* Effect.promise(() => import("./SendPipelineFake.ts"))).layer;
      case "real":
        return SendPipelineReal.layer;
    }
  }),
);
