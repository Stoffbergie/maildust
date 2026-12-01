/**
 * Text typed to start a reply before the reply's editor has the keyboard. While a reply is
 * opening, every printable key lands here instead of firing a shortcut; the editor takes the text
 * when it gains focus.
 */
let buffer: string | null = null;
let abandonTimer: ReturnType<typeof setTimeout> | undefined;

const ABANDON_MILLIS = 2_000;

export function beginTypeAhead(first: string) {
  buffer = first;
  clearTimeout(abandonTimer);
  abandonTimer = setTimeout(() => {
    buffer = null;
  }, ABANDON_MILLIS);
}

/** Keeps the typed text for as long as the reply it is for is still being opened. */
export function holdTypeAhead() {
  clearTimeout(abandonTimer);
}

export function isTypingAhead(): boolean {
  return buffer !== null;
}

export function addToTypeAhead(text: string) {
  if (buffer !== null) buffer += text;
}

export function eraseFromTypeAhead() {
  if (buffer !== null) buffer = buffer.slice(0, -1);
}

/** The text typed so far, which the caller now owns. Ends the type-ahead. */
export function takeTypeAhead(): string {
  const text = buffer ?? "";
  buffer = null;
  clearTimeout(abandonTimer);
  return text;
}
