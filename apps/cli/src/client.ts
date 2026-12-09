import {
  LOCAL_GROUPS_PATH,
  LocalAccessError,
  LocalGroupsResponse,
  LocalOperation,
  LocalRpcGroup,
  type ActionGroup,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";

import { accessToken, endpointUrl } from "./connection.ts";
import { runningEndpoint } from "./startApp.ts";

type Call = (
  payload: unknown,
) => Effect.Effect<unknown, LocalAccessError | RpcClientError.RpcClientError>;

interface CachedClient {
  readonly url: string;
  readonly token: string;
  readonly operations: Record<string, Call>;
}

const unreachable = new LocalAccessError({
  code: "notRunning",
  detail: "Maildust did not answer.",
  next: "Ask the owner to open Maildust, then try again.",
});

const unreadable = new LocalAccessError({
  code: "failed",
  detail: "Maildust's answer could not be read.",
  next: "Check that this CLI came with the Maildust app that is running.",
});

const unauthorized = new LocalAccessError({
  code: "unauthorized",
  detail: "Maildust rejected this connection's token.",
  next: "Check the token in Maildust and try again.",
});

const decodeGroups = Schema.decodeUnknownEffect(LocalGroupsResponse);

function isUnreachable(error: RpcClientError.RpcClientError): boolean {
  return error.reason._tag === "HttpError" && error.reason.kind === "TransportError";
}

function isIdempotentOperation(tag: string): boolean {
  const rpc = LocalRpcGroup.requests.get(tag);
  if (rpc === undefined) return false;
  const operation = Context.getOption(rpc.annotations, LocalOperation);
  return Option.isSome(operation) && operation.value.idempotent;
}

const clientLock = Semaphore.makeUnsafe(1);
let cachedClient: CachedClient | null = null;

function invalidateClient(stale: CachedClient): void {
  if (cachedClient === stale) cachedClient = null;
}

const getOrBuildClient = (endpoint: typeof runningEndpoint | typeof endpointUrl) =>
  clientLock.withPermits(1)(
    Effect.gen(function* () {
      if (cachedClient !== null) return cachedClient;
      const url = yield* endpoint;
      const token = yield* accessToken;
      const scope = yield* Scope.make();
      const protocol = RpcClient.layerProtocolHttp({
        url,
        transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
      }).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));
      const client = yield* RpcClient.make(LocalRpcGroup).pipe(
        Effect.provide(protocol),
        Scope.provide(scope),
      );
      const built: CachedClient = {
        url,
        token,
        operations: client as unknown as Record<string, Call>,
      };
      cachedClient = built;
      return built;
    }),
  );

const withConnection = Effect.fn("cli.withConnection")(function* <A, R>(
  endpoint: typeof runningEndpoint | typeof endpointUrl,
  use: (connection: CachedClient) => Effect.Effect<A, LocalAccessError, R>,
  mayRetryUnreachable: boolean,
) {
  const existing = cachedClient;
  if (existing !== null) {
    const first = yield* Effect.result(use(existing));
    if (first._tag === "Success") return first.success;
    const code = first.failure.code;
    if (code !== "notRunning" && code !== "unauthorized") return yield* first.failure;
    invalidateClient(existing);
    if (code === "notRunning" && !mayRetryUnreachable) return yield* first.failure;
  }
  const fresh = yield* getOrBuildClient(endpoint);
  return yield* use(fresh);
});

const invokeOn = Effect.fn("cli.invokeOn")(function* (
  connection: CachedClient,
  tag: string,
  payload: unknown,
) {
  const call = connection.operations[tag];
  if (call === undefined) return yield* Effect.die(new Error(`No operation ${tag}.`));
  return yield* call(payload).pipe(
    Effect.catchTag("RpcClientError", (error) =>
      Effect.fail(isUnreachable(error) ? unreachable : unreadable),
    ),
    Effect.catchDefect(() => Effect.fail(unreadable)),
  );
});

const callAt = Effect.fn("cli.callAt")(function* (
  endpoint: typeof runningEndpoint | typeof endpointUrl,
  tag: string,
  payload: unknown,
) {
  return yield* withConnection(
    endpoint,
    (connection) => invokeOn(connection, tag, payload),
    isIdempotentOperation(tag),
  );
});

/** Calls one operation with this connection's token, starting Maildust first when it is closed. */
export const callOperation = (tag: string, payload: unknown) =>
  callAt(runningEndpoint, tag, payload);

/** Calls one operation only when Maildust is already running, for checks nobody asked for. */
export const callIfRunning = (tag: string, payload: unknown) => callAt(endpointUrl, tag, payload);

const fetchGroupsOnce = Effect.fn("cli.fetchGroupsOnce")(function* (url: string, token: string) {
  const http = yield* HttpClient.HttpClient;
  const groupsUrl = `${new URL(url).origin}${LOCAL_GROUPS_PATH}`;
  const response = yield* http
    .execute(HttpClientRequest.get(groupsUrl).pipe(HttpClientRequest.bearerToken(token)))
    .pipe(Effect.mapError(() => unreachable));
  if (response.status === 401) return yield* unauthorized;
  if (response.status === 404) return Option.none<ReadonlyArray<ActionGroup>>();
  if (response.status < 200 || response.status >= 300) return yield* unreadable;
  const body = yield* response.json.pipe(Effect.mapError(() => unreadable));
  const decoded = yield* decodeGroups(body).pipe(Effect.mapError(() => unreadable));
  return Option.some<ReadonlyArray<ActionGroup>>(decoded.groups);
}, Effect.provide(FetchHttpClient.layer));

const overviewGroupsFallback = Effect.gen(function* () {
  const overview = (yield* callIfRunning("overview", {})) as {
    readonly connection: { readonly groups: ReadonlyArray<ActionGroup> };
  };
  return overview.connection.groups;
});

/** Reads the connection's groups from a running Maildust without running a full overview query. */
export const fetchGroupsIfRunning = Effect.fn("cli.fetchGroupsIfRunning")(function* () {
  const groups = yield* withConnection(
    endpointUrl,
    (connection) => fetchGroupsOnce(connection.url, connection.token),
    true,
  );
  return Option.isSome(groups) ? groups.value : yield* overviewGroupsFallback;
});
