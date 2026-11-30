import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hasLaunchToken } from "./auth/launchToken.ts";
import * as ServerConfig from "./config.ts";

export const SENDER_ICON_PATH = "/sender-icon";

const FAKE_ICON_DELAY = "180 millis";

interface FakeMark {
  readonly background: string;
  readonly ink: string;
  readonly paths: ReadonlyArray<string>;
}

const FAKE_MARKS: Readonly<Record<string, FakeMark>> = {
  "riverside.example": {
    background: "#1e3a31",
    ink: "#8fd0b4",
    paths: ["m8 3 4 8 5-5 5 15H2L8 3z"],
  },
  "juniper.example": {
    background: "#3b3024",
    ink: "#e6c29a",
    paths: [
      "M12 7v14",
      "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
    ],
  },
  "northwind.example": {
    background: "#1f2f45",
    ink: "#8fb4e8",
    paths: [
      "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z",
    ],
  },
  "atlas.example.net": {
    background: "#2b2f45",
    ink: "#aeb6ea",
    paths: ["M12 2 2 22h20L12 2z", "M7 14h10"],
  },
};

function fakeIcon(mark: FakeMark): string {
  const strokes = mark.paths
    .map(
      (path) =>
        `<path d="${path}" fill="none" stroke="${mark.ink}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="${mark.background}"/><g transform="translate(20 20) scale(1)">${strokes}</g></svg>`;
}

/**
 * A stand-in for the sender icon service: `GET /sender-icon?address=<email>&size=<px>&token=<t>`
 * answers with a square image, or 204 with no body when there is none. The app asks for twice the
 * size it draws. With the real store it always answers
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
    const mark = FAKE_MARKS[domain];
    if (config.adapters.store !== "fake" || mark === undefined) {
      return HttpServerResponse.empty({ status: 204 });
    }
    yield* Effect.sleep(FAKE_ICON_DELAY);
    return HttpServerResponse.text(fakeIcon(mark), {
      contentType: "image/svg+xml",
      headers: { "cache-control": "private, max-age=86400" },
    });
  }),
);
