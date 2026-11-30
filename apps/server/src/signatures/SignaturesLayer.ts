import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as MailSignaturesFake from "./MailSignaturesFake.ts";
import * as MailSignaturesReal from "./MailSignaturesReal.ts";

/** Mail's real signatures with the real store, made-up ones with the fake. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    switch (config.adapters.store) {
      case "fake":
        return MailSignaturesFake.layer;
      case "real":
        return MailSignaturesReal.layer;
    }
  }),
);
