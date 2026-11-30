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

function loadOf(element: HTMLLinkElement | HTMLStyleElement): Promise<void> {
  return new Promise((resolve) => {
    element.addEventListener("load", () => resolve(), { once: true });
    element.addEventListener("error", () => resolve(), { once: true });
  });
}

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

function backgroundSource(element: Element): string | null {
  const view = element.ownerDocument.defaultView;
  if (view === null) return null;
  const image = view.getComputedStyle(element).backgroundImage;
  return /url\(["']?([^"')]+)["']?\)/.exec(image)?.[1] ?? null;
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
 * Resolves once everything that changes how a just-written frame looks has arrived: its style
 * sheets, the fonts its text uses, and the pictures and picture backgrounds in its first screen,
 * decoded. Called right after the document is written, before any of them can have loaded.
 */
export async function frameSettled(document: Document): Promise<void> {
  const view = document.defaultView as (Window & typeof globalThis) | null;
  if (view === null) return;
  const sheets = [
    ...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]"),
    ...[...document.querySelectorAll("style")].filter((style) =>
      /@import/i.test(style.textContent ?? ""),
    ),
  ];
  await Promise.all(sheets.map(loadOf));
  await settleFonts(document);
  const pictures = [...document.images]
    .filter((picture) => isInFirstView(picture) || takesSpaceOnArrival(picture))
    .slice(0, MAX_WAITED_PICTURES);
  const backgrounds = [...document.querySelectorAll("[style*='url('], [background]")]
    .filter(isInFirstView)
    .map(backgroundSource)
    .filter((source) => source !== null)
    .slice(0, MAX_WAITED_PICTURES);
  await Promise.all([
    ...pictures.map((picture) => picture.decode().catch(() => undefined)),
    ...backgrounds.map((source) => decodePicture(view, source)),
  ]);
  await settleFonts(document);
}
