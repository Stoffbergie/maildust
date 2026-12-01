/** No side of a page's canvas is longer than this, and no canvas holds more pixels. */
export const MAX_CANVAS_SIDE = 8_192;
export const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;

/**
 * How many canvas pixels to draw per page pixel: the screen's sharpness, lowered for a page so
 * large that its canvas would pass either limit, which is then drawn softer instead.
 */
export function canvasRatio(width: number, height: number, screen: number): number {
  const bySide = MAX_CANVAS_SIDE / Math.max(1, width, height);
  const byArea = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height));
  return Math.min(screen, bySide, byArea);
}
