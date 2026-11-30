import { MESSAGE_PICTURE_PATH, MESSAGE_PICTURE_URL_PARAM } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { hasLaunchToken } from "../auth/launchToken.ts";
import * as ServerConfig from "../config.ts";
import { onlyPublicHosts } from "../net/publicHosts.ts";
import { sniffImage } from "../senderIcon/iconImage.ts";
import { fetchLimited } from "../senderIcon/iconSources.ts";

const MAX_PICTURE_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const READABLE_TYPES = new Set(["image/png", "image/gif", "image/webp", "image/jpeg"]);
const PICTURE_HEADERS = {
  "cache-control": "private, max-age=86400",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};
const NO_PICTURE_HEADERS = { "cache-control": "private, max-age=3600" };

function noPicture() {
  return HttpServerResponse.empty({ status: 204, headers: NO_PICTURE_HEADERS });
}

const route = Effect.gen(function* () {
  const client = onlyPublicHosts(yield* HttpClient.HttpClient).pipe(
    HttpClient.followRedirects(MAX_REDIRECTS),
  );
  return HttpRouter.add(
    "GET",
    MESSAGE_PICTURE_PATH,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = HttpServerRequest.toURL(request);
      if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
        return HttpServerResponse.empty({ status: 401 });
      }
      const source = url.value.searchParams.get(MESSAGE_PICTURE_URL_PARAM) ?? "";
      const fetched = yield* fetchLimited(client, source, MAX_PICTURE_BYTES);
      if (Option.isNone(fetched)) return noPicture();
      const sniffed = sniffImage(fetched.value.bytes);
      if (sniffed === null || !READABLE_TYPES.has(sniffed.contentType)) return noPicture();
      return HttpServerResponse.uint8Array(fetched.value.bytes, {
        contentType: sniffed.contentType,
        headers: PICTURE_HEADERS,
      });
    }),
  );
});

/**
 * The message picture route, behind the launch token like the socket. It only fetches public
 * HTTPS addresses and only passes on bytes that are a picture, so it cannot be used to read
 * anything on this Mac or the local network.
 */
export const layer = Layer.unwrap(route).pipe(Layer.provide(FetchHttpClient.layer));
