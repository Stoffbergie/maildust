import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerNotAvailable } from "../adapters.ts";
import * as ServerConfig from "../config.ts";
import * as MailController from "./MailController.ts";
import * as MailControllerFake from "./MailControllerFake.ts";

/** The Mail controller chosen by `ServerConfig.adapters.controller`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.controller) {
      case "fake":
        return MailControllerFake.layer;
      case "real":
        return layerNotAvailable(MailController.MailController, "controller");
    }
  }),
);
