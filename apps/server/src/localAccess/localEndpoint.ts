import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LOCAL_ACCESS_PATH,
  LOCAL_GROUPS_PATH,
  LocalAccessError,
  LocalCaller,
  LocalCallerAuth,
  LocalEndpoint,
  LocalOperation,
  LocalRpcGroup,
  type ActionGroup,
  type LocalActivityOutcome,
  type LocalConnection,
  type LocalGroupsResponse,
} from "@maildust/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import * as ServerConfig from "../config.ts";
import { LocalActivity } from "./LocalActivity.ts";
import { LocalConnections } from "./LocalConnections.ts";
import * as LocalHandlers from "./localHandlers.ts";
import { unauthorized } from "./localScope.ts";

const REAL_ENDPOINT_FILE = "local-endpoint.json";
const SAMPLE_ENDPOINT_FILE = "local-endpoint-sample.json";
const OWNER_ONLY = 0o600;
const BEARER_PREFIX = "Bearer ";

/** Each group as what it lets a connection do, for refusals. */
const GROUP_VERBS: Record<ActionGroup, string> = {
  read: "read",
  organise: "organise",
  draft: "draft",
  send: "send",
  appearance: "change how Maildust looks",
};

/** Fields that name what a call acts on, counted for the activity log. */
const TARGET_FIELDS = [
  "conversation",
  "conversations",
  "message",
  "attachment",
  "attachments",
  "undo",
  "send",
  "theme",
];
/**
 * MCP clients check overview every half minute to see what they may do, and agents wait in a
 * loop, so neither is logged.
 */
const NOT_LOGGED = new Set(["overview", "wait"]);

function targetsOf(payload: unknown): number {
  if (!Predicate.isObject(payload)) return 0;
  let count = 0;
  for (const field of TARGET_FIELDS) {
    const value: unknown = Reflect.get(payload, field);
    if (Array.isArray(value)) count += value.length;
    if (typeof value === "string") count += 1;
  }
  return count;
}

function outcomeOf(exit: Exit.Exit<unknown, unknown>): LocalActivityOutcome {
  if (Exit.isSuccess(exit)) return "done";
  const error = Cause.findErrorOption(exit.cause);
  if (Option.isSome(error) && Schema.is(LocalAccessError)(error.value)) return error.value.code;
  return "failed";
}

const encodeEndpoint = Schema.encodeEffect(Schema.fromJsonString(LocalEndpoint));

/** Finds each call's connection by its token, again on every call, and checks its action group. */
const layerCallerAuth = Layer.effect(
  LocalCallerAuth,
  Effect.gen(function* () {
    const connections = yield* LocalConnections;
    const activity = yield* LocalActivity;
    const log = Effect.fn("LocalAccess.log")(function* (
      connection: LocalConnection,
      tag: string,
      payload: unknown,
      outcome: LocalActivityOutcome,
      durationMillis?: number,
    ) {
      if (NOT_LOGGED.has(tag)) return;
      yield* activity.record({
        at: DateTime.formatIso(yield* DateTime.now),
        connectionId: connection.id,
        connection: connection.name,
        operation: tag,
        targets: targetsOf(payload),
        dryRun: Predicate.isObject(payload) && Reflect.get(payload, "dryRun") === true,
        outcome,
        ...(durationMillis === undefined ? {} : { durationMillis }),
      });
    });
    return LocalCallerAuth.of((effect, { headers, rpc, payload }) =>
      Effect.gen(function* () {
        const authorization = headers["authorization"] ?? "";
        if (!authorization.startsWith(BEARER_PREFIX)) return yield* unauthorized;
        const connection = yield* connections.authenticate(
          authorization.slice(BEARER_PREFIX.length).trim(),
        );
        if (connection === undefined) return yield* unauthorized;
        const operation = Context.getOption(rpc.annotations, LocalOperation);
        if (operation._tag === "None" || !connection.groups.includes(operation.value.group)) {
          const wanted = operation._tag === "None" ? "do that" : GROUP_VERBS[operation.value.group];
          const allowed = connection.groups.map((group) => GROUP_VERBS[group]).join(", ");
          yield* log(connection, rpc._tag, payload, "notPermitted");
          return yield* new LocalAccessError({
            code: "notPermitted",
            detail: `This connection may not ${wanted}; it may ${allowed || "do nothing yet"}.`,
            next: "Ask the owner to allow it in Maildust, or do something this connection may do.",
          });
        }
        const startedAt = yield* Clock.currentTimeMillis;
        return yield* Effect.provideService(effect, LocalCaller, connection).pipe(
          Effect.onExit((exit) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((finishedAt) =>
                log(
                  connection,
                  rpc._tag,
                  payload,
                  outcomeOf(exit),
                  Math.max(0, Math.round(finishedAt - startedAt)),
                ),
              ),
            ),
          ),
        );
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
    const connections = yield* LocalConnections;
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffect();
    yield* RpcServer.make(LocalRpcGroup, RPC_SERVER_OPTIONS).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.forkScoped,
    );
    yield* publishEndpoint;
    const rpcRoute = HttpRouter.add(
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
    const groupsRoute = HttpRouter.add(
      "GET",
      LOCAL_GROUPS_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.headers["origin"] !== undefined) {
          return HttpServerResponse.empty({ status: 403 });
        }
        const authorization = request.headers["authorization"] ?? "";
        if (!authorization.startsWith(BEARER_PREFIX)) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const connection = yield* connections.authenticate(
          authorization.slice(BEARER_PREFIX.length).trim(),
        );
        if (connection === undefined) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const response: LocalGroupsResponse = { groups: connection.groups };
        return HttpServerResponse.jsonUnsafe(response);
      }),
    );
    return Layer.mergeAll(rpcRoute, groupsRoute);
  }),
).pipe(
  Layer.provide(LocalHandlers.layer),
  Layer.provide(layerCallerAuth),
  Layer.provide(RpcSerialization.layerJson),
  Layer.provide(NodeServices.layer),
);
