/** The smallest a message is scaled to fit the reader before its wide parts are wrapped as well. */
export const MIN_SCALE = 0.5;
/** The class on a frame's root that makes its wide parts wrap or shrink to the frame's width. */
export const CONTAIN_WIDE_CLASS = "contain-wide";

/** The rules a frame's own style sheet gets, which apply once the root has the class above. */
export const CONTAIN_WIDE_RULES = [
  `html.${CONTAIN_WIDE_CLASS} body *{overflow-wrap:anywhere;white-space:normal!important;max-width:100%!important;min-width:0!important}`,
  `html.${CONTAIN_WIDE_CLASS} pre,html.${CONTAIN_WIDE_CLASS} pre *{white-space:pre-wrap!important}`,
  `html.${CONTAIN_WIDE_CLASS} table{table-layout:auto!important;width:auto!important}`,
  `html.${CONTAIN_WIDE_CLASS} td,html.${CONTAIN_WIDE_CLASS} th{width:auto!important}`,
].join("\n");

function isTooWide(root: HTMLElement): boolean {
  return root.scrollWidth > root.clientWidth + 1;
}

/**
 * Fits a frame's message to the frame's width, so it is never cut off and never scrolls sideways.
 * Mail set in the app's type wraps first: long strings, lines kept from wrapping and wide tables
 * give way. What is still wider, as a design laid out for a wider page is, is scaled down whole,
 * as Apple Mail does; below half size its wide parts wrap first, and it is then scaled to fit
 * whatever that leaves. Called before the message is shown; returns the scale used.
 */
export function fitToWidth(document: Document, wrapsFirst: boolean): number {
  const root = document.documentElement;
  root.style.removeProperty("zoom");
  root.classList.remove(CONTAIN_WIDE_CLASS);
  if (!isTooWide(root)) return 1;
  if (wrapsFirst) {
    root.classList.add(CONTAIN_WIDE_CLASS);
    if (!isTooWide(root)) return 1;
  }
  let scale = root.clientWidth / root.scrollWidth;
  if (scale < MIN_SCALE && !wrapsFirst) {
    root.classList.add(CONTAIN_WIDE_CLASS);
    if (!isTooWide(root)) return 1;
    scale = root.clientWidth / root.scrollWidth;
  }
  const rounded = Math.floor(scale * 1000) / 1000;
  root.style.setProperty("zoom", String(rounded));
  return rounded;
}
