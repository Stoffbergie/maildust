import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "./auth/launchToken.ts";
import * as ServerConfig from "./config.ts";

export const SENDER_ICON_PATH = "/sender-icon";

const FAKE_ICON_DELAY = "180 millis";
const FAKE_ICON_DOMAINS = new Set(["atlas.example.net", "northwind.example", "juniper.example"]);
const FAKE_ICON_COLORS = ["#2f5bd3", "#0f7b6c", "#b5482b"];

function fakeIcon(domain: string): string {
  const index = [...FAKE_ICON_DOMAINS].indexOf(domain);
  const color = FAKE_ICON_COLORS[index] ?? "#555";
  const letter = domain.slice(0, 1).toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/><text x="32" y="42" font-family="-apple-system,Helvetica,sans-serif" font-size="30" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`;
}

/**
 * A stand-in for the sender icon service: `GET /sender-icon?address=<email>&size=<px>&token=<t>`
 * answers with a square image, or 204 when there is none. With the real store it always answers
 * 204; with fake data a few made-up senders have an icon, served after a short delay.
 */
export const layerSenderIconStandIn = HttpRouter.add(
  "GET",
  SENDER_ICON_PATH,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = HttpServerRequest.toURL(request);
    if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
      return HttpServerResponse.empty({ status: 401 });
    }
    const address = url.value.searchParams.get("address") ?? "";
    const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
    if (config.adapters.store !== "fake" || !FAKE_ICON_DOMAINS.has(domain)) {
      return HttpServerResponse.empty({ status: 204 });
    }
    yield* Effect.sleep(FAKE_ICON_DELAY);
    return HttpServerResponse.text(fakeIcon(domain), {
      contentType: "image/svg+xml",
      headers: { "cache-control": "private, max-age=86400" },
    });
  }),
);
