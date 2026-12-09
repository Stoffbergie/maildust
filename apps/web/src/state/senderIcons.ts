import { SENDER_ICON_ADDRESS_PARAM, SENDER_ICON_PATH } from "@maildust/contracts";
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
/**
 * Prefetched icons loaded at once, only while no icon on screen is loading or waiting. A sender
 * can take two of the service's six lookups, so this leaves room for the icons on screen.
 */
const MAX_PREFETCHING = 2;
/** How many of those the icons asked for later may take, so the next ones always find room. */
const MAX_PREFETCHING_LATER = 1;
/** The service keeps an unsettled answer this long before looking the sender up again. */
const RETRY_DELAY_MILLIS = 2 * 60 * 1000;
const MAX_RETRIES = 3;
const MAX_SETTLED_ICONS = 500;

/** The sizes a sender icon is drawn at: in the list and chips, an earlier message, the open one. */
export type SenderIconSize = 20 | 28 | 36;

const LARGEST_SIZE: SenderIconSize = 36;

export function senderIconKey(address: string, size: SenderIconSize): string {
  return `${address.trim().toLowerCase()}|${size}`;
}

const settled = new Map<string, string | null>();
const mountedIcons = new Set<string>();

/**
 * One sender's icon at a drawn size: its data URL once ready, or null for the monogram. Scoped
 * per key so settling one icon updates only the avatars that show it.
 */
export const senderIconFamily = Atom.family((key: string) =>
  Atom.writable(
    (get) => {
      mountedIcons.add(key);
      get.addFinalizer(() => {
        mountedIcons.delete(key);
      });
      return settled.get(key) ?? null;
    },
    (context, value: string | null) => context.setSelf(value),
  ),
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
/** Icons asked for ahead of being shown: the latest batch wanted next, then the rest. */
let prefetchNext: Array<IconRequest> = [];
let prefetchLater: Array<IconRequest> = [];
let prefetching = 0;
/** Icons with a retry waiting, and how many retries each has run. */
const retryPending = new Set<string>();
const retriesRun = new Map<string, number>();
let loading = 0;
let drawnScale = 0;
/** Counts display scale changes, so a drawing made for an earlier scale is not shown. */
let scaleChanges = 0;

function evictOldestSettled() {
  if (settled.size <= MAX_SETTLED_ICONS) return;
  let excess = settled.size - MAX_SETTLED_ICONS;
  for (const key of Array.from(settled.keys())) {
    if (excess <= 0) return;
    if (mountedIcons.has(key)) continue;
    settled.delete(key);
    excess -= 1;
    const evictedRequest = requests.get(key);
    requests.delete(key);
    if (evictedRequest !== undefined) {
      const stillReferenced = Array.from(requests.values()).some(
        (candidate) => candidate.address === evictedRequest.address,
      );
      if (!stillReferenced) layouts.delete(evictedRequest.address);
    }
  }
}

function settle(key: string, source: string | null) {
  settled.delete(key);
  settled.set(key, source);
  if (mountedIcons.has(key)) appAtomRegistry.set(senderIconFamily(key), source);
  evictOldestSettled();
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

function load(request: IconRequest, finished: () => void) {
  const scaleWhenStarted = scaleChanges;
  drawIcon(request)
    .catch(() => MONOGRAM)
    .then((drawing) => {
      if (drawing.askAgain) askAgainLater(request);
      else retriesRun.delete(request.key);
      if (scaleWhenStarted === scaleChanges) settle(request.key, drawing.drawn);
    })
    .finally(() => {
      finished();
      pump();
    });
}

/** Loads icons on screen first; prefetched ones only load while none of those is loading or waits. */
function pump() {
  while (loading < MAX_LOADING && queue.length > 0) {
    const request = queue.shift();
    if (request === undefined) return;
    queued.delete(request.key);
    loading += 1;
    load(request, () => {
      loading -= 1;
    });
  }
  if (loading > 0 || queue.length > 0) return;
  while (prefetching < MAX_PREFETCHING) {
    const request = nextPrefetch();
    if (request === undefined) return;
    prefetching += 1;
    load(request, () => {
      prefetching -= 1;
    });
  }
}

function nextPrefetch(): IconRequest | undefined {
  if (prefetchNext.length > 0) return prefetchNext.shift();
  if (prefetching < MAX_PREFETCHING_LATER) return prefetchLater.shift();
  return undefined;
}

function withoutKeys(waiting: ReadonlyArray<IconRequest>, keys: ReadonlySet<string>) {
  return waiting.filter((request) => !keys.has(request.key));
}

/** Moves an icon waiting as a prefetch to the icons on screen, when a row showing it appears. */
function promote(key: string) {
  const request = [...prefetchNext, ...prefetchLater].find((waiting) => waiting.key === key);
  if (request === undefined) return;
  const keys = new Set([key]);
  prefetchNext = withoutKeys(prefetchNext, keys);
  prefetchLater = withoutKeys(prefetchLater, keys);
  enqueue(request);
  pump();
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
  if (settled.has(key)) {
    const existing = settled.get(key) ?? null;
    settled.delete(key);
    settled.set(key, existing);
  }
  if (requests.has(key)) {
    promote(key);
    return;
  }
  if (drawnScale === 0) followDisplayScale();
  const request: IconRequest = { key, address: normalized, size };
  requests.set(key, request);
  enqueue(request);
  pump();
}

/** Whether prefetched icons go before those already waiting, or after them. */
export type PrefetchOrder = "next" | "later";

/**
 * Asks ahead for the icons of senders about to be shown, always behind every icon on screen, so
 * they are ready when their rows appear.
 */
export function prefetchSenderIcons(
  addresses: ReadonlyArray<string>,
  size: SenderIconSize,
  order: PrefetchOrder,
) {
  if (drawnScale === 0) followDisplayScale();
  const waitingKeys = new Set([...prefetchNext, ...prefetchLater].map((waiting) => waiting.key));
  const batch = new Map<string, IconRequest>();
  for (const address of addresses) {
    const normalized = address.trim().toLowerCase();
    if (!normalized.includes("@")) continue;
    const key = senderIconKey(normalized, size);
    const known = requests.get(key);
    if (known === undefined) {
      const request: IconRequest = { key, address: normalized, size };
      requests.set(key, request);
      batch.set(key, request);
    } else if (order === "next" && waitingKeys.has(key)) {
      batch.set(key, known);
    }
  }
  const inBatch = new Set(batch.keys());
  if (order === "next") {
    const superseded = withoutKeys(prefetchNext, inBatch);
    prefetchNext = [...batch.values()];
    prefetchLater = [...superseded, ...withoutKeys(prefetchLater, inBatch)];
  } else {
    prefetchLater = [...prefetchLater, ...batch.values()];
  }
  pump();
}
