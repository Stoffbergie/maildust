import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { IconImage } from "./iconImage.ts";
import * as SenderIcons from "./SenderIcons.ts";

const FAKE_ICON_DELAY = "180 millis";
const FAKE_ICON_COLORS = new Map([
  ["atlas.example.net", "#2f5bd3"],
  ["northwind.example", "#0f7b6c"],
  ["juniper.example", "#b5482b"],
]);

function fakeIcon(domain: string, color: string): IconImage {
  const letter = domain.slice(0, 1).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/><text x="32" y="42" font-family="-apple-system,Helvetica,sans-serif" font-size="30" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`;
  return { bytes: new TextEncoder().encode(svg), contentType: "image/svg+xml" };
}

/** A few made-up senders have an icon, served after a short delay like a cold lookup. */
export const layer = Layer.succeed(
  SenderIcons.SenderIcons,
  SenderIcons.SenderIcons.of({
    iconFor: Effect.fn("SenderIconsFake.iconFor")(function* (address: string) {
      const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
      const color = FAKE_ICON_COLORS.get(domain);
      if (color === undefined)
        return { image: Option.none<IconImage>(), outcome: "settled" as const };
      yield* Effect.sleep(FAKE_ICON_DELAY);
      return { image: Option.some(fakeIcon(domain, color)), outcome: "settled" as const };
    }),
  }),
);
