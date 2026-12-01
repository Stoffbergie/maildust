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
 * bytes: a picture whose size is known by then keeps its space; one that is not may move the
 * page when it arrives.
 */
const SIZE_WAIT_MILLIS = 120;
const SIZE_POLL_MILLIS = 8;
/**
 * How long a frame waits for a sender's font. Fonts are used only if they arrive in this short
 * block, as `font-display: optional` says, so a font that misses it never swaps in later.
 */
const FONT_WAIT_MILLIS = 100;
const MAX_FONT_ROUNDS = 3;

/**
 * A picture that is shown but has no space yet, because neither the sender nor the sizes found
 * ahead gave it one: the page moves when it arrives, wherever it is.
 */
function takesSpaceOnArrival(picture: HTMLImageElement): boolean {
  if (picture.complete || picture.getClientRects().length === 0) return false;
  const box = picture.getBoundingClientRect();
  return box.width === 0 || box.height === 0;
}

/** Resolves once a picture's size is known, which is long before its last byte. */
function sizeKnown(picture: HTMLImageElement): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (picture.naturalWidth > 0 || picture.complete) {
        resolve();
        return;
      }
      setTimeout(check, SIZE_POLL_MILLIS);
    };
    check();
  });
}

async function settleFonts(document: Document) {
  for (let round = 0; round < MAX_FONT_ROUNDS; round += 1) {
    void document.body?.offsetHeight;
    if (document.fonts.status !== "loading") return;
    await document.fonts.ready;
  }
}

/**
 * Every font of a frame, including those a linked style sheet declares, is used only if it
 * arrives in its short block, so text never swaps to it once it is shown.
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
 * Resolves once a frame's layout is final: its fonts have arrived or missed their short block,
 * and every picture that gave no size has one, or has had a short wait for it. Picture bytes are
 * not waited for: they paint into the space already kept. Called once the frame's document is
 * parsed and its style sheets have arrived.
 */
export async function frameSettled(document: Document): Promise<void> {
  keepFontsOnceShown(document);
  await withinLimit(settleFonts(document), FONT_WAIT_MILLIS);
  const unsized = [...document.images].filter(takesSpaceOnArrival).slice(0, MAX_WAITED_PICTURES);
  await withinLimit(Promise.all(unsized.map(sizeKnown)), SIZE_WAIT_MILLIS);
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
