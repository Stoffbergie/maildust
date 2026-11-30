// @effect-diagnostics nodeBuiltinImport:off -- The connection's own address lookup is Node's, and that is where the check has to sit.
import * as NodeDns from "node:dns";
import type * as NodeNet from "node:net";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { isPublicAddress, isPublicWebUrl } from "@mailbridge/shared/publicAddress";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, type HttpClientError } from "effect/http";

export class NotPublicHostError extends Schema.TaggedError<NotPublicHostError>()(
  "NotPublicHostError",
  { url: Schema.String },
) {}

/** A client that only reaches HTTPS addresses on the public internet. */
export type PublicHttpClient = HttpClient.HttpClient.With<
  HttpClientError.HttpClientError | NotPublicHostError
>;

/**
 * Limits a client to HTTPS addresses on the public internet. The addresses it is given come out
 * of mail, so a request that would reach this Mac or the local network is refused before it is
 * sent. Redirects are not followed underneath it: add `HttpClient.followRedirects` on top to
 * follow them, and every hop is checked the same way.
 */
export function onlyPublicHosts<E, R>(
  client: HttpClient.HttpClient.With<E, R>,
): HttpClient.HttpClient.With<E | NotPublicHostError, R> {
  return HttpClient.transform(client, (send, request) =>
    Effect.gen(function* () {
      const isPublic = yield* Effect.promise(() => isPublicWebUrl(request.url, ["https:"]));
      if (!isPublic) return yield* new NotPublicHostError({ url: request.url });
      return yield* send;
    }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })),
  );
}

/**
 * The address lookup of every connection the public client opens. A host is connected to only
 * when all it resolves to is public, and the connection goes to an address that passed, so a
 * host cannot answer once for the check and differently for the connection.
 */
const lookUpPublicAddress: NodeNet.LookupFunction = (hostname, options, callback) => {
  NodeDns.lookup(hostname, { ...options, all: true }, (error, found) => {
    if (error !== null) {
      callback(error, "", 0);
      return;
    }
    const first = found[0];
    if (first === undefined || !found.every((entry) => isPublicAddress(entry.address))) {
      callback(new Error(`${hostname} is not on the public internet.`), "", 0);
      return;
    }
    if (options.all === true) callback(null, found);
    else callback(null, first.address, first.family);
  });
};

/**
 * The HTTP client for addresses that come out of mail. Wrap it in `onlyPublicHosts` as well,
 * which refuses plain HTTP and hosts written as private IP addresses before any connection.
 */
export const layerHttpClient: Layer.Layer<HttpClient.HttpClient> =
  NodeHttpClient.layerNodeHttpOptions({ lookup: lookUpPublicAddress });
