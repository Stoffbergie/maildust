import { SENDER_ICON_ADDRESS_PARAM, SENDER_ICON_PATH } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveServerUrl } from "../rpc/connection";
import {
  type PictureLayout,
  drawSenderIcon,
  isSharpEnough,
  layoutPicture,
  loadSenderPicture,
} from "./senderIconPicture";

const MAX_LOADING = 6;
/** The service keeps an unsettled answer this long before looking the sender up again. */
const RETRY_DELAY_MILLIS = 2 * 60 * 1000;
const MAX_RETRIES = 3;

/** The sizes a sender icon is drawn at: in the list and chips, an earlier message, the open one. */
export type SenderIconSize = 20 | 28 | 36;

const LARGEST_SIZE: SenderIconSize = 36;

export function senderIconKey(address: string, size: SenderIconSize): string {
  return `${address.trim().toLowerCase()}|${size}`;
}

/**
 * Each sender's icon by address and drawn size: the drawn icon's address once it is ready to show,
 * or null when there is none. A key not in the map has not been asked for yet. A missing icon is
 * normal and is remembered for the session, so the monogram simply stays.
 */
export const senderIconsAtom = Atom.make<ReadonlyMap<string, string | null>>(new Map()).pipe(
  Atom.keepAlive,
);

interface IconRequest {
  readonly key: string;
  readonly address: string;
  readonly size: SenderIconSize;
}

const requests = new Map<string, IconRequest>();
const layouts = new Map<string, PictureLayout | null>();
const queue: Array<IconRequest> = [];
const queued = new Set<string>();
/** Icons with a retry waiting, and how many retries each has run. */
const retryPending = new Set<string>();
const retriesRun = new Map<string, number>();
let loading = 0;
let drawnScale = 0;
/** Counts display scale changes, so a drawing made for an earlier scale is not shown. */
let scaleChanges = 0;

function settle(key: string, source: string | null) {
  appAtomRegistry.update(senderIconsAtom, (current) => new Map(current).set(key, source));
}

/** How the sender's picture sits in a circle, read from its pixels once per sender. */
function layoutFor(address: string, image: HTMLImageElement): PictureLayout | null {
  const known = layouts.get(address);
  if (known !== undefined) return known;
  const layout = layoutPicture(image);
  layouts.set(address, layout);
  return layout;
}

interface Drawing {
  /** The drawn icon's address, or null for the monogram. */
  readonly drawn: string | null;
  readonly askAgain: boolean;
}

const MONOGRAM: Drawing = { drawn: null, askAgain: false };

/**
 * Draws the icon at the display's scale and decodes it, so it shows at once when swapped in. The
 * picture comes from the browser's cache after the first time and is not kept. When the service
 * has no answer yet, the monogram shows and the sender is asked about again later.
 */
async function drawIcon(request: IconRequest): Promise<Drawing> {
  const source = resolveServerUrl(SENDER_ICON_PATH, {
    [SENDER_ICON_ADDRESS_PARAM]: request.address,
  });
  if (source === null) return MONOGRAM;
  const load = await loadSenderPicture(source);
  if (load.kind === "later") return { drawn: null, askAgain: true };
  if (load.kind === "none") return MONOGRAM;
  return { drawn: await drawPicture(request, load.image), askAgain: false };
}

async function drawPicture(request: IconRequest, image: HTMLImageElement): Promise<string | null> {
  const layout = layoutFor(request.address, image);
  if (layout === null) return null;
  const largestPixels = Math.round(LARGEST_SIZE * drawnScale);
  if (!isSharpEnough(image, layout, largestPixels)) return null;
  const pixels = Math.round(request.size * drawnScale);
  const drawn = drawSenderIcon(image, layout, pixels);
  if (drawn === null) return null;
  const ready = new Image();
  ready.src = drawn;
  await ready.decode();
  return drawn;
}

function enqueue(request: IconRequest) {
  if (queued.has(request.key)) return;
  queued.add(request.key);
  queue.push(request);
}

/** One retry waits at a time; it counts when it runs, and the last one used clears the record. */
function askAgainLater(request: IconRequest) {
  if (retryPending.has(request.key)) return;
  if ((retriesRun.get(request.key) ?? 0) >= MAX_RETRIES) {
    retriesRun.delete(request.key);
    return;
  }
  retryPending.add(request.key);
  setTimeout(() => {
    retryPending.delete(request.key);
    retriesRun.set(request.key, (retriesRun.get(request.key) ?? 0) + 1);
    enqueue(request);
    pump();
  }, RETRY_DELAY_MILLIS);
}

function pump() {
  while (loading < MAX_LOADING && queue.length > 0) {
    const request = queue.shift();
    if (request === undefined) return;
    queued.delete(request.key);
    loading += 1;
    const scaleWhenStarted = scaleChanges;
    drawIcon(request)
      .catch(() => MONOGRAM)
      .then((drawing) => {
        if (drawing.askAgain) askAgainLater(request);
        else retriesRun.delete(request.key);
        if (scaleWhenStarted === scaleChanges) settle(request.key, drawing.drawn);
      })
      .finally(() => {
        loading -= 1;
        pump();
      });
  }
}

/** Redraws every icon when the window moves to a display of another scale. */
function followDisplayScale() {
  drawnScale = window.devicePixelRatio;
  window
    .matchMedia(`(resolution: ${drawnScale}dppx)`)
    .addEventListener("change", redrawAtNewScale, { once: true });
}

function redrawAtNewScale() {
  scaleChanges += 1;
  followDisplayScale();
  for (const request of requests.values()) {
    if (!retryPending.has(request.key)) enqueue(request);
  }
  pump();
}

/**
 * Asks once per session for a sender's icon at a size, drawn from as many pixels as the display
 * shows. The service answers with an image, or 204 when it has none; any failure counts as none.
 */
export function requestSenderIcon(address: string, size: SenderIconSize) {
  const normalized = address.trim().toLowerCase();
  if (!normalized.includes("@")) return;
  const key = senderIconKey(normalized, size);
  if (requests.has(key)) return;
  if (drawnScale === 0) followDisplayScale();
  const request: IconRequest = { key, address: normalized, size };
  requests.set(key, request);
  enqueue(request);
  pump();
}
