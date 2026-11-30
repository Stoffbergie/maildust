// @effect-diagnostics-next-line nodeBuiltinImport:off -- NodeHttpServer takes a Node server factory.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { ServerBootstrap } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as ServerConfig from "./config.ts";
import * as ControllerLayer from "./controller/ControllerLayer.ts";
import * as EngineLayer from "./engine/EngineLayer.ts";
import { layerHealth } from "./http.ts";
import * as SendLayer from "./send/SendLayer.ts";
import { layerSenderIconStandIn } from "./senderIcon.ts";
import * as StoreLayer from "./store/StoreLayer.ts";
import * as Ws from "./ws.ts";

const layerMailServices = Layer.mergeAll(
  ControllerLayer.layer,
  SendLayer.layer,
  EngineLayer.layer,
).pipe(Layer.provideMerge(StoreLayer.layer));

const layerHttpServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return NodeHttpServer.layer(() => NodeHttp.createServer(), {
      host: config.host,
      port: config.port,
    });
  }),
);

/** The request logger is off because socket URLs carry the launch token. */
const layerRoutes = HttpRouter.serve(
  Layer.mergeAll(Ws.layer, layerHealth, layerSenderIconStandIn),
  {
    disableLogger: true,
  },
);

export const layer = (bootstrap: ServerBootstrap | undefined) =>
  layerRoutes.pipe(
    Layer.provide(layerMailServices),
    Layer.provide(layerHttpServer),
    Layer.provide(ServerConfig.layer(bootstrap)),
  );
