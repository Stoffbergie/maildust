// @effect-diagnostics-next-line nodeBuiltinImport:off -- NodeHttpServer takes a Node server factory.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { ServerBootstrap } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import * as AttachmentRenders from "./attachmentPreview/AttachmentRenders.ts";
import * as AttachmentRoutes from "./attachmentPreview/attachmentRoutes.ts";
import * as BlockingLayer from "./blocking/BlockingLayer.ts";
import * as ServerConfig from "./config.ts";
import * as ServerActivity from "./serverActivity.ts";
import * as ControllerLayer from "./controller/ControllerLayer.ts";
import * as EngineLayer from "./engine/EngineLayer.ts";
import { layerHealth } from "./http.ts";
import * as LocalConnectionsLive from "./localAccess/LocalConnectionsLive.ts";
import * as LocalActivity from "./localAccess/LocalActivity.ts";
import * as LocalChanges from "./localAccess/LocalChanges.ts";
import * as LocalDrafts from "./localAccess/LocalDrafts.ts";
import * as LocalHandles from "./localAccess/LocalHandles.ts";
import * as LocalEndpoint from "./localAccess/localEndpoint.ts";
import * as MessagePictureRoute from "./messagePicture/messagePictureRoute.ts";
import * as MessageResourceRoute from "./messageResource/messageResourceRoute.ts";
import * as SendActivity from "./send/SendActivity.ts";
import * as SendLayer from "./send/SendLayer.ts";
import * as ScheduledSends from "./send/ScheduledSends.ts";
import * as SenderIconLayer from "./senderIcon/SenderIconLayer.ts";
import * as SenderIconRoute from "./senderIcon/senderIconRoute.ts";
import * as ThemeBackgroundRoute from "./themes/themeBackgroundRoute.ts";
import * as SignaturesLayer from "./signatures/SignaturesLayer.ts";
import * as InboxStartLive from "./inboxStart/InboxStartLive.ts";
import * as ActionsInFlight from "./settle/ActionsInFlight.ts";
import * as SettlesLive from "./settle/SettlesLive.ts";
import * as SnoozesLive from "./snooze/SnoozesLive.ts";
import * as Triage from "./snooze/Triage.ts";
import * as ThemesLive from "./themes/ThemesLive.ts";
import * as StoreLayer from "./store/StoreLayer.ts";
import * as UnsubscribeLayer from "./unsubscribe/UnsubscribeLayer.ts";
import * as Ws from "./ws.ts";

const layerMailServices = Layer.mergeAll(
  ControllerLayer.layer,
  SendLayer.layer,
  EngineLayer.layer,
).pipe(Layer.provideMerge(StoreLayer.layer), Layer.provideMerge(SendActivity.layer));

const layerTriage = Triage.layer.pipe(
  Layer.provideMerge(SnoozesLive.layer),
  Layer.provideMerge(InboxStartLive.layer),
  Layer.provideMerge(SettlesLive.layer),
  Layer.provideMerge(ActionsInFlight.layer),
);

const layerFeatureBase = Layer.mergeAll(
  UnsubscribeLayer.layer,
  SenderIconLayer.layer,
  SignaturesLayer.layer,
  AttachmentRenders.layer,
  BlockingLayer.layer,
  ThemesLive.layer,
  LocalConnectionsLive.layer,
  LocalHandles.layer,
  LocalDrafts.layer,
  LocalActivity.layer,
  layerTriage,
).pipe(Layer.provideMerge(layerMailServices));

const layerFeatureServices = Layer.mergeAll(LocalChanges.layer, ScheduledSends.layer).pipe(
  Layer.provideMerge(layerFeatureBase),
);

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
  Layer.mergeAll(
    Ws.layer,
    LocalEndpoint.layer,
    layerHealth,
    SenderIconRoute.layer,
    MessagePictureRoute.layer,
    MessageResourceRoute.layer,
    AttachmentRoutes.routes,
    ThemeBackgroundRoute.layer,
  ),
  { disableLogger: true },
);

export const layer = (
  bootstrap: ServerBootstrap | undefined,
  options?: ServerConfig.ServerRuntimeOptions,
) =>
  layerRoutes.pipe(
    Layer.provide(layerFeatureServices),
    Layer.provide(layerHttpServer),
    Layer.provideMerge(ServerActivity.layer),
    Layer.provideMerge(ServerConfig.layer(bootstrap, options)),
  );
