import { isPublicWebUrl } from "@mailbridge/shared/publicAddress";
import * as Effect from "effect/Effect";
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
