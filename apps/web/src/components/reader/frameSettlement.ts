import { createContext } from "react";

/**
 * Lets an open message say that it is still settling: loading its body, or the fonts, style sheets
 * and first pictures that change how its frame looks. `begin` returns the call that says it has.
 */
export interface FrameSettlement {
  readonly begin: () => () => void;
}

export const FrameSettlementContext = createContext<FrameSettlement>({
  begin: () => () => undefined,
});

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

function backgroundSource(view: Window, element: Element): string | null {
  const image = view.getComputedStyle(element).backgroundImage;
  if (image === "none") return null;
  return /url\(["']?([^"')]+)["']?\)/.exec(image)?.[1] ?? null;
}

/**
 * The background pictures of the first screen, from whatever set them: an inline style, an
 * attribute or one of the sender's style sheets.
 */
function firstViewBackgrounds(view: Window, document: Document): ReadonlyArray<string> {
  const sources = new Set<string>();
  const elements = document.body?.getElementsByTagName("*") ?? [];
  const count = Math.min(elements.length, MAX_BACKGROUND_CANDIDATES);
  for (let index = 0; index < count && sources.size < MAX_WAITED_PICTURES; index += 1) {
    const element = elements[index];
    if (element === undefined || !isInFirstView(element)) continue;
    const source = backgroundSource(view, element);
    if (source !== null) sources.add(source);
  }
  return [...sources];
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
