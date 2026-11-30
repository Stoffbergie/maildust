import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveServerUrl } from "../rpc/connection";

const SENDER_ICON_PATH = "/sender-icon";
/** One size for every place an icon shows, at twice its largest drawn size for sharp edges. */
const SENDER_ICON_PIXELS = 64;
const MAX_LOADING = 6;

/**
 * Each sender's icon, by lower-cased address: the image's address once it has fully loaded and
 * decoded, or null when there is none. An address not in the map has not been asked for yet.
 * A missing icon is normal and is remembered for the session, so the monogram simply stays.
 */
export const senderIconsAtom = Atom.make<ReadonlyMap<string, string | null>>(new Map()).pipe(
  Atom.keepAlive,
);

const requested = new Set<string>();
const queue: Array<string> = [];
let loading = 0;

function settle(id: string, source: string | null) {
  appAtomRegistry.update(senderIconsAtom, (current) => new Map(current).set(id, source));
}

function pump() {
  while (loading < MAX_LOADING && queue.length > 0) {
    const id = queue.shift();
    if (id === undefined) return;
    const source = resolveServerUrl(SENDER_ICON_PATH, {
      address: id,
      size: String(SENDER_ICON_PIXELS),
    });
    if (source === null) {
      settle(id, null);
      continue;
    }
    loading += 1;
    const image = new Image();
    image.decoding = "async";
    image.src = source;
    image
      .decode()
      .then(() => settle(id, image.naturalWidth > 0 ? source : null))
      .catch(() => settle(id, null))
      .finally(() => {
        loading -= 1;
        pump();
      });
  }
}

/** Asks for a sender's icon once per session; it shows only after it has loaded and decoded. */
export function requestSenderIcon(address: string) {
  const id = address.trim().toLowerCase();
  if (!id.includes("@") || requested.has(id)) return;
  requested.add(id);
  queue.push(id);
  pump();
}
