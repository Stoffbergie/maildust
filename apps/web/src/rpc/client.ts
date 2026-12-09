import { MailRpcGroup } from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import { appAtomRegistry } from "./atomRegistry";
import { resolveSocketUrl } from "./connection";
import { socketStateAtom } from "./connectionState";

export class MissingConnectionError extends Schema.TaggedError<MissingConnectionError>()(
  "MissingConnectionError",
  {},
) {
  override get message(): string {
    return "No server connection. Open Maildust from the desktop app or from the link the dev server printed.";
  }
}

export type MailRpcClient = RpcClient.FromGroup<typeof MailRpcGroup, RpcClientError.RpcClientError>;

/** The one RPC client for this window's local server. Raw RPC calls stay inside `rpc/` and `state/`. */
export class MailClient extends Context.Service<MailClient, MailRpcClient>()(
  "@maildust/web/rpc/client/MailClient",
) {}

/** A server that stops answering for this long is treated as gone and the socket is reopened. */
const PING_TIMEOUT = "30 seconds";
const PING_INTERVAL = "30 seconds";

const layerConnectionHooks = Layer.succeed(RpcClient.ConnectionHooks)({
  onConnect: Effect.sync(() => appAtomRegistry.set(socketStateAtom, "connected")),
  onDisconnect: Effect.sync(() => appAtomRegistry.set(socketStateAtom, "reconnecting")),
});

const layerProtocol = Layer.unwrap(
  Effect.gen(function* () {
    const socketUrl = resolveSocketUrl();
    if (socketUrl === null) return yield* new MissingConnectionError();
    return Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        retryTransientErrors: true,
        pingInterval: PING_INTERVAL,
        pingTimeout: PING_TIMEOUT,
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Socket.layerWebSocket(socketUrl).pipe(
            Layer.provide(Socket.layerWebSocketConstructorGlobal),
          ),
          RpcSerialization.layerJson,
          layerConnectionHooks,
        ),
      ),
    );
  }),
);

export const layer = Layer.effect(MailClient, RpcClient.make(MailRpcGroup)).pipe(
  Layer.provide(layerProtocol),
);
