import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerResponse } from "effect/http";

import * as ServerConfig from "./config.ts";

/**
 * Unauthenticated loopback readiness check. Reports that the server is up together with its
 * owner kind and process id so `Maildust.app` can verify ownership before handing over from
 * `Maildust Helper.app`.
 */
export const layerHealth = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const body = { ok: true, owner: config.owner, pid: process.pid };
    return HttpRouter.add("GET", "/health", HttpServerResponse.jsonUnsafe(body));
  }),
);
