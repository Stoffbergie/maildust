/** The smallest a message is scaled to fit the reader before its wide parts are wrapped as well. */
export const MIN_SCALE = 0.5;
/** The class on a frame's root that makes its wide parts wrap or shrink to the frame's width. */
export const CONTAIN_WIDE_CLASS = "contain-wide";

/** The rules a frame's own style sheet gets, which apply once the root has the class above. */
export const CONTAIN_WIDE_RULES = [
  `html.${CONTAIN_WIDE_CLASS} body *{overflow-wrap:anywhere;text-wrap-mode:wrap!important;max-width:100%!important;min-width:0!important;box-sizing:border-box!important}`,
  `html.${CONTAIN_WIDE_CLASS} table{table-layout:auto!important;width:auto!important}`,
  `html.${CONTAIN_WIDE_CLASS} td,html.${CONTAIN_WIDE_CLASS} th{width:auto!important}`,
].join("\n");

function isTooWide(root: HTMLElement): boolean {
  return root.scrollWidth > root.clientWidth + 1;
}

/**
 * Fits a frame's message to the frame's width, so it is never cut off and never scrolls sideways.
 * Mail set in the app's type wraps first: long strings, lines kept from wrapping and wide tables
 * give way, while the sender's own line breaks stay. What is still wider, as a design laid out
 * for a wider page is, is scaled down whole, as Apple Mail does; below half size, or when scaling
 * cannot make it fit because its width follows the frame's, its wide parts wrap first, and it is
 * then scaled to fit whatever that leaves. Called before the message is shown; returns the scale,
 * which it also leaves on the root as `data-scale`.
 */
export function fitToWidth(document: Document, wrapsFirst: boolean): number {
  const scale = fittedScale(document.documentElement, wrapsFirst);
  document.documentElement.dataset.scale = String(scale);
  return scale;
}

function fittedScale(root: HTMLElement, wrapsFirst: boolean): number {
  root.style.removeProperty("zoom");
  root.classList.remove(CONTAIN_WIDE_CLASS);
  if (!isTooWide(root)) return 1;
  if (wrapsFirst) {
    root.classList.add(CONTAIN_WIDE_CLASS);
    if (!isTooWide(root)) return 1;
  }
  const contain = (): number | null => {
    root.style.removeProperty("zoom");
    root.classList.add(CONTAIN_WIDE_CLASS);
    return isTooWide(root) ? null : 1;
  };
  if (root.clientWidth / root.scrollWidth < MIN_SCALE && !wrapsFirst && contain() === 1) return 1;
  const scaled = zoomToFit(root);
  if (!isTooWide(root) || root.classList.contains(CONTAIN_WIDE_CLASS)) return scaled;
  return contain() ?? zoomToFit(root);
}

/** Scales the root so its content fits its width, as far as scaling can do that. */
function zoomToFit(root: HTMLElement): number {
  const scale = Math.floor((root.clientWidth / root.scrollWidth) * 1000) / 1000;
  root.style.setProperty("zoom", String(scale));
  return scale;
}
