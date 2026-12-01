/**
 * Text typed to start a reply before the reply's editor has the keyboard. While a reply is
 * opening, every printable key lands here instead of firing a shortcut; the editor takes the text
 * when it gains focus.
 */
let buffer: string | null = null;
let abandonTimer: ReturnType<typeof setTimeout> | undefined;
/** True while a reply is being opened: typed text is kept for as long as that takes. */
let isHeld = false;

const ABANDON_MILLIS = 2_000;

function abandonLater() {
  clearTimeout(abandonTimer);
  if (isHeld) return;
  abandonTimer = setTimeout(() => {
    buffer = null;
  }, ABANDON_MILLIS);
}

export function beginTypeAhead(first: string) {
  buffer = first;
  abandonLater();
}

/** Keeps typed text, however the typing started, for as long as a reply is being opened. */
export function holdTypeAhead() {
  isHeld = true;
  buffer ??= "";
  clearTimeout(abandonTimer);
}

/** The reply is open, or was given up: typed text is kept only a short while longer. */
export function releaseTypeAhead() {
  isHeld = false;
  if (buffer !== null) abandonLater();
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
  isHeld = false;
  clearTimeout(abandonTimer);
  return text;
}
