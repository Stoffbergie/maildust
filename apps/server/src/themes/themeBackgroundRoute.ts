import { THEME_BACKGROUND_PATH, THEME_BACKGROUND_THEME_PARAM } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "../auth/launchToken.ts";
import * as ServerConfig from "../config.ts";
import { Themes } from "./Themes.ts";

const IMAGE_HEADERS = {
  "cache-control": "private, max-age=86400",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "cross-origin",
};

/** A theme's background image, behind the launch token like the socket. */
export const layer = HttpRouter.add(
  "GET",
  THEME_BACKGROUND_PATH,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const themes = yield* Themes;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
      return HttpServerResponse.empty({ status: 401 });
    }
    const themeId = url.value.searchParams.get(THEME_BACKGROUND_THEME_PARAM) ?? "";
    const image = yield* themes.background(themeId);
    if (Option.isNone(image)) return HttpServerResponse.empty({ status: 404 });
    return HttpServerResponse.uint8Array(image.value.bytes, {
      contentType: image.value.contentType,
      headers: IMAGE_HEADERS,
    });
  }),
);
