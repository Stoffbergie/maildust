import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as MailEngineFake from "./MailEngineFake.ts";
import * as MailEngineReal from "./MailEngineReal.ts";

/** The Mail engine chosen by `ServerConfig.adapters.engine`. It reads store access from `MailStore`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.engine) {
      case "fake":
        return MailEngineFake.layer;
      case "real":
        return MailEngineReal.layer;
    }
  }),
);
