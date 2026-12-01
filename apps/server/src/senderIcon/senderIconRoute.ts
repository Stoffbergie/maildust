import {
  SENDER_ICON_ADDRESS_PARAM,
  SENDER_ICON_MAX_SIZE,
  SENDER_ICON_MIN_SIZE,
  SENDER_ICON_PATH,
  SENDER_ICON_SIZE_PARAM,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "../auth/launchToken.ts";
import * as ServerConfig from "../config.ts";
import * as SenderIcons from "./SenderIcons.ts";

const ADDRESS_PATTERN = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const ICON_HEADERS = {
  "cache-control": "private, max-age=86400",
  "x-content-type-options": "nosniff",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
};
const NO_ICON_HEADERS = {
  "cache-control": "private, max-age=3600",
  "access-control-allow-origin": "*",
};
const REFUSED_HEADERS = { "access-control-allow-origin": "*" };
/** A site that refused us shows the monogram now, without retries, and is asked again tomorrow. */
const REFUSED_ICON_HEADERS = { "cache-control": "no-store", "access-control-allow-origin": "*" };
const RETRY_AFTER_SECONDS = 120;
const TRY_LATER_HEADERS = {
  "cache-control": "no-store",
  "retry-after": String(RETRY_AFTER_SECONDS),
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "retry-after",
};

function noIcon() {
  return HttpServerResponse.empty({ status: 204, headers: NO_ICON_HEADERS });
}

function isWantedSize(value: string | null): boolean {
  if (value === null) return true;
  const size = Number(value);
  return Number.isInteger(size) && size >= SENDER_ICON_MIN_SIZE && size <= SENDER_ICON_MAX_SIZE;
}

/** The sender icon route, behind the launch token like the socket. */
export const layer = HttpRouter.add(
  "GET",
  SENDER_ICON_PATH,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const icons = yield* SenderIcons.SenderIcons;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
      return HttpServerResponse.empty({ status: 401, headers: REFUSED_HEADERS });
    }
    const address = url.value.searchParams.get(SENDER_ICON_ADDRESS_PARAM)?.trim() ?? "";
    if (!isWantedSize(url.value.searchParams.get(SENDER_ICON_SIZE_PARAM))) {
      return HttpServerResponse.empty({ status: 400, headers: REFUSED_HEADERS });
    }
    if (!ADDRESS_PATTERN.test(address)) return noIcon();
    const answer = yield* icons.iconFor(address);
    if (Option.isSome(answer.image)) {
      return HttpServerResponse.uint8Array(answer.image.value.bytes, {
        contentType: answer.image.value.contentType,
        headers: ICON_HEADERS,
      });
    }
    if (answer.outcome === "settled") return noIcon();
    if (answer.outcome === "refused") {
      return HttpServerResponse.empty({ status: 204, headers: REFUSED_ICON_HEADERS });
    }
    return HttpServerResponse.empty({ status: 503, headers: TRY_LATER_HEADERS });
  }),
);
