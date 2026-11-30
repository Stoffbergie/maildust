type Reveal = (index: number) => void;

let reveal: Reveal | null = null;

/** The visible message list registers how to scroll a row into view. */
export function registerListReveal(next: Reveal | null) {
  reveal = next;
}

/** Scrolls the list so a row the keyboard moved to is visible. */
export function revealListRow(index: number) {
  if (index >= 0) reveal?.(index);
}
