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

const MAX_WAITED_PICTURES = 32;
/**
 * How long a frame waits for the size of a picture that gave none, which arrives with its first
 * bytes. A warmed message knows its sizes already and does not wait.
 */
const SIZE_WAIT_MILLIS = 120;
const SIZE_POLL_MILLIS = 8;
/** The box a picture keeps when its size is still unknown at the deadline. */
const FALLBACK_RATIO = "2 / 1";
const FALLBACK_MAX_HEIGHT = "240px";
/** A picture this small once it arrives is a tracking pixel, not something to look at. */
const TRACKING_PIXEL_SIZE = 3;

/**
 * A picture that is shown but has no space yet, because neither the sender nor the sizes found
 * ahead gave it one: the page would move when it arrives.
 */
function takesSpaceOnArrival(picture: HTMLImageElement): boolean {
  const view = picture.ownerDocument.defaultView;
  if (picture.complete || picture.getClientRects().length === 0 || view === null) return false;
  const box = picture.getBoundingClientRect();
  const style = view.getComputedStyle(picture);
  const edges = (...properties: ReadonlyArray<string>) =>
    properties.reduce((total, property) => total + parseFloat(style.getPropertyValue(property)), 0);
  const contentWidth =
    box.width - edges("border-left-width", "border-right-width", "padding-left", "padding-right");
  const contentHeight =
    box.height - edges("border-top-width", "border-bottom-width", "padding-top", "padding-bottom");
  return contentWidth < 1 || contentHeight < 1;
}

/** The width a picture's own box gets: the sender's, else the width it has room for now. */
function fallbackWidth(picture: HTMLImageElement): string {
  const width = picture.getAttribute("width");
  if (width !== null && /^\d+$/.test(width)) return `${width}px`;
  const room = picture.parentElement?.clientWidth ?? 0;
  return room > 0 ? `${room}px` : "100%";
}

function hasSize(picture: HTMLImageElement): boolean {
  return picture.naturalWidth > 0 || picture.complete;
}

/** Resolves when every picture has a size, at the deadline, or when the frame is taken down. */
function sizesKnown(pictures: ReadonlyArray<HTMLImageElement>, stop: AbortSignal): Promise<void> {
  const deadline = performance.now() + SIZE_WAIT_MILLIS;
  return new Promise((resolve) => {
    const check = () => {
      const done = stop.aborted || performance.now() >= deadline || pictures.every(hasSize);
      if (done) {
        resolve();
        return;
      }
      setTimeout(check, SIZE_POLL_MILLIS);
    };
    check();
  });
}

/**
 * Gives a picture whose size never arrived a box of its own, so it paints into kept space when
 * it does arrive: the sender's width, or the width it has room for, fixed so a table around it
 * does not change when it arrives, at a 2:1 shape no taller than 240px,
 * with the picture fitted inside. One that turns out to be a tracking pixel stays empty.
 */
function keepFallbackBox(picture: HTMLImageElement) {
  const setStyle = (property: string, value: string) =>
    picture.style.setProperty(property, value, "important");
  setStyle("width", fallbackWidth(picture));
  setStyle("max-width", "100%");
  setStyle("height", "auto");
  setStyle("aspect-ratio", FALLBACK_RATIO);
  setStyle("max-height", FALLBACK_MAX_HEIGHT);
  setStyle("object-fit", "contain");
  picture.addEventListener(
    "load",
    () => {
      const isTrackingPixel =
        picture.naturalWidth <= TRACKING_PIXEL_SIZE || picture.naturalHeight <= TRACKING_PIXEL_SIZE;
      if (isTrackingPixel) setStyle("visibility", "hidden");
    },
    { once: true },
  );
}

/**
 * Every font of a frame, including those a linked style sheet declares, is used only if it is
 * there when the frame is shown, so text never swaps to it afterwards.
 */
function keepFontsOnceShown(document: Document) {
  document.fonts.forEach((face) => {
    if (face.display !== "optional") face.display = "optional";
  });
}

/** Resolves when the work does, or at the limit, whichever comes first. */
export function withinLimit(work: Promise<unknown>, millis: number): Promise<void> {
  const done = work.then(() => undefined);
  return Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, millis))]);
}

/**
 * Resolves once a frame's layout is final: every picture that gave no size has one, or has had a
 * short wait and then a box of its own. Fonts are never waited for, and picture bytes are not
 * waited for: they paint into the space already kept. Called once the frame's document is parsed
 * and its style sheets have arrived.
 */
export async function frameSettled(document: Document, stop: AbortSignal): Promise<void> {
  keepFontsOnceShown(document);
  const unsized = [...document.images].filter(takesSpaceOnArrival).slice(0, MAX_WAITED_PICTURES);
  if (unsized.length === 0) return;
  await sizesKnown(unsized, stop);
  if (stop.aborted) return;
  for (const picture of unsized) {
    if (!hasSize(picture)) keepFallbackBox(picture);
  }
}

/** A picture that fails keeps its space, empty, with no broken-picture mark or alt text. */
export function hideFailedPictures(document: Document): () => void {
  const hide = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === "IMG") target.style.setProperty("visibility", "hidden", "important");
  };
  document.addEventListener("error", hide, true);
  return () => document.removeEventListener("error", hide, true);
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
