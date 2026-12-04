import { LocalAccessError, LocalRpcGroup } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";

import { accessToken, endpointUrl } from "./connection.ts";
import { runningEndpoint } from "./startApp.ts";

type Call = (
  payload: unknown,
) => Effect.Effect<unknown, LocalAccessError | RpcClientError.RpcClientError>;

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

function isUnreachable(error: RpcClientError.RpcClientError): boolean {
  return error.reason._tag === "HttpError" && error.reason.kind === "TransportError";
}

const callAt = Effect.fn("cli.callAt")(function* (
  endpoint: typeof runningEndpoint,
  tag: string,
  payload: unknown,
) {
  const url = yield* endpoint;
  const token = yield* accessToken;
  const protocol = RpcClient.layerProtocolHttp({
    url,
    transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
  }).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));
  return yield* Effect.gen(function* () {
    const client = yield* RpcClient.make(LocalRpcGroup);
    const operations = client as unknown as Record<string, Call>;
    const call = operations[tag];
    if (call === undefined) return yield* Effect.die(new Error(`No operation ${tag}.`));
    return yield* call(payload);
  }).pipe(
    Effect.scoped,
    Effect.provide(protocol),
    Effect.catchTag("RpcClientError", (error) =>
      Effect.fail(isUnreachable(error) ? unreachable : unreadable),
    ),
    Effect.catchDefect(() => Effect.fail(unreadable)),
  );
});

/** Calls one operation with this connection's token, starting Maildust first when it is closed. */
export const callOperation = (tag: string, payload: unknown) =>
  callAt(runningEndpoint, tag, payload);

/** Calls one operation only when Maildust is already running, for checks nobody asked for. */
export const callIfRunning = (tag: string, payload: unknown) => callAt(endpointUrl, tag, payload);
