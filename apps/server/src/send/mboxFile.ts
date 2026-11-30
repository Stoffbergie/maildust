const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** `From MAILER-DAEMON Mon Nov 30 11:50:39 2026`, the separator line that opens an mbox message. */
export function separatorLine(date: Date): string {
  const weekday = WEEKDAYS[date.getUTCDay()];
  const month = MONTHS[date.getUTCMonth()];
  const day = twoDigits(date.getUTCDate());
  const time = `${twoDigits(date.getUTCHours())}:${twoDigits(date.getUTCMinutes())}:${twoDigits(date.getUTCSeconds())}`;
  return `From MAILER-DAEMON ${weekday} ${month} ${day} ${time} ${date.getUTCFullYear()}`;
}

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const GREATER_THAN = 0x3e;
const FROM_SPACE = new TextEncoder().encode("From ");
const ESCAPE = new TextEncoder().encode(">");
const NEWLINE = new TextEncoder().encode("\n");

/**
 * Whether a line starts with `From ` after any number of `>`. Such a line gets one more `>` in
 * front (the mboxrd rule), so it can never be read as the start of another message.
 */
export function needsFromEscape(line: Uint8Array): boolean {
  let offset = 0;
  while (offset < line.length && line[offset] === GREATER_THAN) offset += 1;
  if (line.length - offset < FROM_SPACE.length) return false;
  return FROM_SPACE.every((byte, index) => line[offset + index] === byte);
}

function concat(pieces: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const piece of pieces) {
    result.set(piece, offset);
    offset += piece.length;
  }
  return result;
}

/**
 * Writes one message as a complete mbox file: the separator line, the message with LF line
 * endings and every `From ` line escaped, and the blank line that ends it. Works on bytes, so
 * any 8-bit content passes through unchanged.
 */
export function toMbox(message: Uint8Array, date: Date): Uint8Array {
  const pieces: Array<Uint8Array> = [new TextEncoder().encode(`${separatorLine(date)}\n`)];
  let lineStart = 0;
  while (lineStart < message.length) {
    const lineFeed = message.indexOf(LINE_FEED, lineStart);
    const nextStart = lineFeed === -1 ? message.length : lineFeed + 1;
    let lineEnd = lineFeed === -1 ? message.length : lineFeed;
    if (lineEnd > lineStart && message[lineEnd - 1] === CARRIAGE_RETURN) lineEnd -= 1;
    const line = message.subarray(lineStart, lineEnd);
    if (needsFromEscape(line)) pieces.push(ESCAPE);
    pieces.push(line, NEWLINE);
    lineStart = nextStart;
  }
  pieces.push(NEWLINE);
  return concat(pieces);
}
