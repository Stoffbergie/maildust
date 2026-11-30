import { MailRpcGroup } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import * as DesktopBackend from "./DesktopBackend.ts";

/** A server that stops answering for this long is treated as gone and the socket is reopened. */
const PING_TIMEOUT = "15 seconds";

/**
 * The app's own connection to its server, separate from the window's, so work that must go on
 * with the window closed, such as the Dock badge, has one.
 */
export class DesktopMailClient extends Context.Service<
  DesktopMailClient,
  RpcClient.FromGroup<typeof MailRpcGroup, RpcClientError.RpcClientError>
>()("@mailbridge/desktop/backend/DesktopMailClient") {}

const layerProtocol = Layer.unwrap(
  Effect.gen(function* () {
    const backend = yield* DesktopBackend.DesktopBackend;
    return Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({ retryTransientErrors: true, pingTimeout: PING_TIMEOUT }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Socket.layerWebSocket(backend.connection.socketUrl).pipe(
            Layer.provide(Socket.layerWebSocketConstructorGlobal),
          ),
          RpcSerialization.layerJson,
        ),
      ),
    );
  }),
);

export const layer = Layer.effect(DesktopMailClient, RpcClient.make(MailRpcGroup)).pipe(
  Layer.provide(layerProtocol),
);
