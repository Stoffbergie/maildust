import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LOCAL_ACCESS_PATH,
  LocalAccessError,
  LocalCaller,
  LocalCallerAuth,
  LocalEndpoint,
  LocalOperation,
  LocalRpcGroup,
} from "@maildust/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import * as ServerConfig from "../config.ts";
import { LocalConnections } from "./LocalConnections.ts";
import * as LocalHandlers from "./localHandlers.ts";

const REAL_ENDPOINT_FILE = "local-endpoint.json";
const SAMPLE_ENDPOINT_FILE = "local-endpoint-sample.json";
const OWNER_ONLY = 0o600;
const BEARER_PREFIX = "Bearer ";

const encodeEndpoint = Schema.encodeEffect(Schema.fromJsonString(LocalEndpoint));

const unauthorized = new LocalAccessError({
  code: "unauthorized",
  detail: "This connection's token is wrong or the connection was revoked.",
  next: "Ask the owner for a new connection in Maildust.",
});

/** Finds each call's connection by its token, again on every call, and checks its action group. */
const layerCallerAuth = Layer.effect(
  LocalCallerAuth,
  Effect.gen(function* () {
    const connections = yield* LocalConnections;
    return LocalCallerAuth.of((effect, { headers, rpc }) =>
      Effect.gen(function* () {
        const authorization = headers["authorization"] ?? "";
        if (!authorization.startsWith(BEARER_PREFIX)) return yield* unauthorized;
        const connection = yield* connections.authenticate(
          authorization.slice(BEARER_PREFIX.length).trim(),
        );
        if (connection === undefined) return yield* unauthorized;
        const operation = Context.getOption(rpc.annotations, LocalOperation);
        if (operation._tag === "None" || !connection.groups.includes(operation.value.group)) {
          const group = operation._tag === "None" ? "do that" : operation.value.group;
          return yield* new LocalAccessError({
            code: "notPermitted",
            detail: `This connection may not ${group}; it may ${connection.groups.join(", ") || "do nothing yet"}.`,
            next: "Ask the owner to allow it in Maildust, or do something this connection may do.",
          });
        }
        return yield* Effect.provideService(effect, LocalCaller, connection);
      }),
    );
  }),
);

/**
 * Publishes where this server listens in a file only the owner can read, so the CLI can find it
 * after the port changes. It holds no token. The file is removed when the server stops, unless
 * another server wrote over it.
 */
const publishEndpoint = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_ENDPOINT_FILE : REAL_ENDPOINT_FILE;
  const path = `${directory}/${fileName}`;
  const text = yield* encodeEndpoint({
    url: `http://${config.host}:${config.port}${LOCAL_ACCESS_PATH}`,
  });
  yield* Effect.acquireRelease(
    Effect.gen(function* () {
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text, { mode: OWNER_ONLY });
      yield* fileSystem.chmod(temporary, OWNER_ONLY);
      yield* fileSystem.rename(temporary, path);
    }),
    () =>
      fileSystem.readFileString(path).pipe(
        Effect.flatMap((current) => (current === text ? fileSystem.remove(path) : Effect.void)),
        Effect.ignore,
      ),
  ).pipe(
    Effect.catch(() =>
      Effect.logWarning("Where the local endpoint listens could not be published."),
    ),
  );
});

const RPC_SERVER_OPTIONS = {
  disableTracing: true,
  disableFatalDefects: true,
} as const;

/**
 * The endpoint MCP clients and the CLI call, on the loopback address only. A request from a
 * browser page is refused before any call runs; every call needs a connection's token.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffect();
    yield* RpcServer.make(LocalRpcGroup, RPC_SERVER_OPTIONS).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.forkScoped,
    );
    yield* publishEndpoint;
    return HttpRouter.add(
      "POST",
      LOCAL_ACCESS_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers["origin"] !== undefined) {
          return HttpServerResponse.empty({ status: 403 });
        }
        return yield* httpEffect;
      }),
    );
  }),
).pipe(
  Layer.provide(LocalHandlers.layer),
  Layer.provide(layerCallerAuth),
  Layer.provide(RpcSerialization.layerJson),
  Layer.provide(NodeServices.layer),
);
