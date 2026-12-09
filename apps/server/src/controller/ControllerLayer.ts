import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as MailControllerReal from "./MailControllerReal.ts";

/** The Mail controller chosen by `ServerConfig.adapters.controller`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.controller) {
      case "fake":
        return (yield* Effect.promise(() => import("./MailControllerFake.ts"))).layer;
      case "real":
        return MailControllerReal.layer;
    }
  }),
);
