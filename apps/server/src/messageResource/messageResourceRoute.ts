import {
  MESSAGE_RESOURCE_KIND_PARAM,
  MESSAGE_RESOURCE_PATH,
  MESSAGE_RESOURCE_URL_PARAM,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "../auth/launchToken.ts";
import * as ServerConfig from "../config.ts";
import { layerHttpClient, onlyPublicHosts } from "../net/publicHosts.ts";
import { fetchLimited } from "../senderIcon/iconSources.ts";
import { cleanLinkedStyleSheet } from "../store/messageHtml.ts";

const MAX_STYLE_BYTES = 256 * 1024;
const MAX_FONT_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;
const RESOURCE_HEADERS = {
  "cache-control": "private, max-age=86400",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};
const NO_RESOURCE_HEADERS = { "cache-control": "private, max-age=3600" };

function noResource() {
  return HttpServerResponse.empty({ status: 204, headers: NO_RESOURCE_HEADERS });
}

function startsWith(bytes: Uint8Array, magic: ReadonlyArray<number>): boolean {
  return magic.every((value, index) => bytes[index] === value);
}

/** The type of a font file from its first bytes: WOFF2, WOFF, TrueType or OpenType. */
function sniffFont(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x77, 0x4f, 0x46, 0x32])) return "font/woff2";
  if (startsWith(bytes, [0x77, 0x4f, 0x46, 0x46])) return "font/woff";
  if (startsWith(bytes, [0x00, 0x01, 0x00, 0x00]) || startsWith(bytes, [0x74, 0x72, 0x75, 0x65])) {
    return "font/ttf";
  }
  if (startsWith(bytes, [0x4f, 0x54, 0x54, 0x4f])) return "font/otf";
  return null;
}

/** A style sheet is text that is not a web page or a binary file. */
function readStyleSheet(bytes: Uint8Array): string | null {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const start = text.trimStart().slice(0, 64).toLowerCase();
  if (start.startsWith("<") || text.includes("\u0000")) return null;
  return text;
}

const route = Effect.gen(function* () {
  const client = onlyPublicHosts(yield* HttpClient.HttpClient).pipe(
    HttpClient.followRedirects(MAX_REDIRECTS),
  );
  return HttpRouter.add(
    "GET",
    MESSAGE_RESOURCE_PATH,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = HttpServerRequest.toURL(request);
      if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
        return HttpServerResponse.empty({ status: 401 });
      }
      const source = url.value.searchParams.get(MESSAGE_RESOURCE_URL_PARAM) ?? "";
      const kind = url.value.searchParams.get(MESSAGE_RESOURCE_KIND_PARAM);
      if (kind === "font") {
        const fetched = yield* fetchLimited(client, source, MAX_FONT_BYTES);
        if (Option.isNone(fetched)) return noResource();
        const contentType = sniffFont(fetched.value.bytes);
        if (contentType === null) return noResource();
        return HttpServerResponse.uint8Array(fetched.value.bytes, {
          contentType,
          headers: RESOURCE_HEADERS,
        });
      }
      if (kind === "style") {
        const fetched = yield* fetchLimited(client, source, MAX_STYLE_BYTES);
        if (Option.isNone(fetched)) return noResource();
        const sheet = readStyleSheet(fetched.value.bytes);
        if (sheet === null) return noResource();
        return HttpServerResponse.text(cleanLinkedStyleSheet(sheet, fetched.value.url), {
          contentType: "text/css; charset=utf-8",
          headers: RESOURCE_HEADERS,
        });
      }
      return noResource();
    }),
  );
});

/**
 * The message resource route, behind the launch token like the socket. It only fetches public
 * HTTPS addresses, sends no cookies or referrer, and only passes on a cleaned style sheet or the
 * bytes of a font, so it cannot be used to read anything on this Mac or the local network.
 */
export const layer = Layer.unwrap(route).pipe(Layer.provide(layerHttpClient));
