import {
  SENDER_ICON_ADDRESS_PARAM,
  SENDER_ICON_PATH,
  SENDER_ICON_SIZE_PARAM,
} from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveServerUrl } from "../rpc/connection";

const MAX_LOADING = 6;

/** The sizes a sender icon is drawn at: in the list and chips, an earlier message, the open one. */
export type SenderIconSize = 20 | 28 | 36;

export function senderIconKey(address: string, size: SenderIconSize): string {
  return `${address.trim().toLowerCase()}|${size}`;
}

/**
 * Each sender's icon by address and drawn size: the image's address once it has fully loaded and
 * decoded, or null when there is none. A key not in the map has not been asked for yet. A missing
 * icon is normal and is remembered for the session, so the monogram simply stays.
 */
export const senderIconsAtom = Atom.make<ReadonlyMap<string, string | null>>(new Map()).pipe(
  Atom.keepAlive,
);

interface IconRequest {
  readonly key: string;
  readonly address: string;
  readonly pixels: number;
}

const requested = new Set<string>();
const queue: Array<IconRequest> = [];
let loading = 0;

function settle(key: string, source: string | null) {
  appAtomRegistry.update(senderIconsAtom, (current) => new Map(current).set(key, source));
}

function pump() {
  while (loading < MAX_LOADING && queue.length > 0) {
    const request = queue.shift();
    if (request === undefined) return;
    const source = resolveServerUrl(SENDER_ICON_PATH, {
      [SENDER_ICON_ADDRESS_PARAM]: request.address,
      [SENDER_ICON_SIZE_PARAM]: String(request.pixels),
    });
    if (source === null) {
      settle(request.key, null);
      continue;
    }
    loading += 1;
    const image = new Image();
    image.decoding = "async";
    image.src = source;
    image
      .decode()
      .then(() => settle(request.key, image.naturalWidth > 0 ? source : null))
      .catch(() => settle(request.key, null))
      .finally(() => {
        loading -= 1;
        pump();
      });
  }
}

/**
 * Asks once per session for a sender's icon at twice the size it is drawn, for sharp edges. The
 * service answers with an image, or 204 when it has none; any failure counts as none.
 */
export function requestSenderIcon(address: string, size: SenderIconSize) {
  const normalized = address.trim().toLowerCase();
  if (!normalized.includes("@")) return;
  const key = senderIconKey(normalized, size);
  if (requested.has(key)) return;
  requested.add(key);
  queue.push({ key, address: normalized, pixels: size * 2 });
  pump();
}
