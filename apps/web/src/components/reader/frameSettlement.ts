import { createContext } from "react";

/**
 * Lets an open message say that it is still settling: loading its body, or the fonts, style sheets
 * and first pictures that change how its frame looks. `begin` returns the call that says it has.
 */
export interface FrameSettlement {
  readonly begin: () => () => void;
  /** Resolves when the conversation is shown, settled or not: a frame waits no longer. */
  readonly whenShown: () => Promise<void>;
}

export const FrameSettlementContext = createContext<FrameSettlement>({
  begin: () => () => undefined,
  whenShown: () => Promise.resolve(),
});

/**
 * How long a message is waited for before it is shown as far as it has got: the reader's limit
 * for a conversation, and a frame's own limit for the style sheets its work waits on.
 */
export const SETTLE_LIMIT_MILLIS = 2_500;

/** How far down a frame its pictures are waited for: what can be on screen when it opens. */
const FIRST_VIEW_HEIGHT = 1_400;
const MAX_WAITED_PICTURES = 32;
const MAX_FONT_ROUNDS = 3;
/** How many elements, from the top, are looked at for a background picture. */
const MAX_BACKGROUND_CANDIDATES = 4_000;

function isInFirstView(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.top < FIRST_VIEW_HEIGHT && box.width > 0 && box.height > 0;
}

/**
 * A picture that is shown but has no space yet, because neither the sender nor the sizes found
 * ahead gave it one: the page moves when it arrives, wherever it is.
 */
function takesSpaceOnArrival(picture: HTMLImageElement): boolean {
  if (picture.complete || picture.getClientRects().length === 0) return false;
  const box = picture.getBoundingClientRect();
  return box.width === 0 || box.height === 0;
}

/**
 * A `url()` in a computed background: quoted, which may hold any character but its quote, such
 * as `banner(1).png`, or bare.
 */
const BACKGROUND_URL = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)/g;

/** Every picture in an element's background, which can be several layers. */
function backgroundSources(view: Window, element: Element): ReadonlyArray<string> {
  const image = view.getComputedStyle(element).backgroundImage;
  if (image === "none") return [];
  const sources: Array<string> = [];
  for (const match of image.matchAll(BACKGROUND_URL)) {
    const quoted = match[1] ?? match[2];
    const source = quoted === undefined ? match[3] : quoted.replace(/\\(.)/g, "$1");
    if (source !== undefined && source !== "") sources.push(source);
  }
  return sources;
}

/**
 * The background pictures of the first screen, from whatever set them: an inline style, an
 * attribute or one of the sender's style sheets.
 */
function firstViewBackgrounds(view: Window, document: Document): ReadonlyArray<string> {
  const sources = new Set<string>();
  const page = [document.documentElement, document.body].filter((element) => element !== null);
  const inside = document.body?.getElementsByTagName("*") ?? [];
  const elements = [...page, ...Array.from(inside).slice(0, MAX_BACKGROUND_CANDIDATES)];
  for (const element of elements) {
    if (sources.size >= MAX_WAITED_PICTURES) break;
    if (!isInFirstView(element)) continue;
    for (const source of backgroundSources(view, element)) sources.add(source);
  }
  return [...sources].slice(0, MAX_WAITED_PICTURES);
}

/**
 * Notes every style sheet of a frame as it arrives or fails. Installed right after the document
 * is written: a sheet's load or error event always comes later, so none is missed.
 */
export interface SheetArrivals {
  /** Resolves once every linked or imported sheet in the parsed document has arrived or failed. */
  readonly all: () => Promise<void>;
  /** True when a sheet in the parsed document has not arrived yet. */
  readonly isWaiting: () => boolean;
  readonly stop: () => void;
}

function sheetsOf(document: Document): ReadonlyArray<Element> {
  return [
    ...document.querySelectorAll("link[rel~=stylesheet]"),
    ...[...document.querySelectorAll("style")].filter((style) =>
      /@import/i.test(style.textContent ?? ""),
    ),
  ];
}

/** Resolves when the work does, or at the limit, whichever comes first. */
export function withinLimit(work: Promise<void>, millis: number): Promise<void> {
  return Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, millis))]);
}

export function watchSheetArrivals(document: Document): SheetArrivals {
  const arrived = new WeakSet<EventTarget>();
  const waiting = new Map<EventTarget, () => void>();
  const onArrival = (event: Event) => {
    const target = event.target;
    if (target === null) return;
    arrived.add(target);
    waiting.get(target)?.();
    waiting.delete(target);
  };
  document.addEventListener("load", onArrival, true);
  document.addEventListener("error", onArrival, true);
  const pending = () => sheetsOf(document).filter((sheet) => !arrived.has(sheet));
  return {
    isWaiting: () => pending().length > 0,
    all: () =>
      Promise.all(
        pending().map((sheet) => new Promise<void>((resolve) => waiting.set(sheet, resolve))),
      ).then(() => undefined),
    stop: () => {
      document.removeEventListener("load", onArrival, true);
      document.removeEventListener("error", onArrival, true);
      for (const resolve of waiting.values()) resolve();
      waiting.clear();
    },
  };
}

function decodePicture(view: Window & typeof globalThis, source: string): Promise<void> {
  const picture = new view.Image();
  picture.src = source;
  return picture.decode().catch(() => undefined);
}

async function settleFonts(document: Document) {
  for (let round = 0; round < MAX_FONT_ROUNDS; round += 1) {
    void document.body?.offsetHeight;
    if (document.fonts.status !== "loading") return;
    await document.fonts.ready;
  }
}

/**
 * Resolves once everything that changes how a frame looks has arrived: the fonts its text uses,
 * pictures that take space only when they arrive, and the pictures and picture backgrounds in its
 * first screen, decoded. Called once the frame's document is parsed and its style sheets have
 * arrived.
 */
export async function frameSettled(document: Document): Promise<void> {
  const view = document.defaultView as (Window & typeof globalThis) | null;
  if (view === null) return;
  await settleFonts(document);
  const pictures = [...document.images]
    .filter((picture) => isInFirstView(picture) || takesSpaceOnArrival(picture))
    .slice(0, MAX_WAITED_PICTURES);
  const backgrounds = firstViewBackgrounds(view, document);
  await Promise.all([
    ...pictures.map((picture) => picture.decode().catch(() => undefined)),
    ...backgrounds.map((source) => decodePicture(view, source)),
  ]);
  await settleFonts(document);
}
