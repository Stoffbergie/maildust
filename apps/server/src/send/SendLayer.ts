import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerNotAvailable } from "../adapters.ts";
import * as ServerConfig from "../config.ts";
import * as SendPipeline from "./SendPipeline.ts";
import * as SendPipelineFake from "./SendPipelineFake.ts";

/** The send pipeline chosen by `ServerConfig.adapters.send`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.send) {
      case "fake":
        return SendPipelineFake.layer;
      case "real":
        return layerNotAvailable(SendPipeline.SendPipeline, "send");
    }
  }),
);
