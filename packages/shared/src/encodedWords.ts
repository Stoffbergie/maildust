const ENCODED_WORD = /=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi;
const HEX_PAIR = /^[0-9a-f]{2}$/i;
const NOT_BASE64 = /[^A-Za-z0-9+/]/g;
const FOLD = /\r?\n[ \t]*/g;
/** Longer than any real name or subject; a longer one is cut where it is shown. */
const MAX_DISPLAY_LENGTH = 2_000;
const SPACES_AND_LINE_BREAKS = /[ \t\n\r\v\f]+/g;
/** Other control characters, and the direction marks, embeddings, overrides and isolates. */
const HIDDEN_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const FALLBACK_CHARSET = "utf-8";

interface PendingWords {
  readonly charset: string;
  readonly bytes: Array<number>;
}

function charsetOf(label: string): string {
  const withoutLanguage = label.split("*")[0] ?? label;
  const normalized = withoutLanguage.trim().toLowerCase();
  try {
    return new TextDecoder(normalized).encoding;
  } catch {
    return FALLBACK_CHARSET;
  }
}

function quotedPrintableBytes(data: string): Array<number> {
  const bytes: Array<number> = [];
  let index = 0;
  while (index < data.length) {
    const character = data.charAt(index);
    const hex = data.slice(index + 1, index + 3);
    if (character === "=" && HEX_PAIR.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 3;
      continue;
    }
    if (character === "_") {
      bytes.push(0x20);
    } else {
      bytes.push(...new TextEncoder().encode(character));
    }
    index += 1;
  }
  return bytes;
}

function base64Bytes(data: string): Array<number> {
  const cleaned = data.replace(NOT_BASE64, "");
  const usable = cleaned.slice(0, cleaned.length - (cleaned.length % 4 === 1 ? 1 : 0));
  const padded = usable.padEnd(Math.ceil(usable.length / 4) * 4, "=");
  try {
    return Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return [];
  }
}

function wordBytes(encoding: string, data: string): Array<number> {
  const unfolded = data.replace(FOLD, "").trim();
  if (encoding.toLowerCase() === "b") return base64Bytes(unfolded);
  return quotedPrintableBytes(unfolded);
}

function decoded(pending: PendingWords | null): string {
  if (pending === null) return "";
  return new TextDecoder(pending.charset).decode(new Uint8Array(pending.bytes));
}

/**
 * Decodes the RFC 2047 encoded words in a header value, leniently: a charset written loosely,
 * such as `utf8`, either encoding letter in either case, spaces or line folds inside a word, and
 * adjacent words joined before decoding, so a character split across two words survives.
 */
export function decodeEncodedWords(text: string): string {
  if (!text.includes("=?")) return text;
  let result = "";
  let pending: PendingWords | null = null;
  let position = 0;
  for (const match of text.matchAll(ENCODED_WORD)) {
    const between = text.slice(position, match.index);
    const followsWord = pending !== null && between.trim() === "";
    if (!followsWord) {
      result += decoded(pending) + between;
      pending = null;
    }
    const charset = charsetOf(match[1] ?? "");
    const bytes = wordBytes(match[2] ?? "q", match[3] ?? "");
    if (pending !== null && pending.charset === charset) {
      for (const byte of bytes) pending.bytes.push(byte);
    } else {
      result += decoded(pending);
      pending = { charset, bytes };
    }
    position = match.index + match[0].length;
  }
  return result + decoded(pending) + text.slice(position);
}

/**
 * A name or subject as text to draw: decoded, with line breaks as spaces, with control characters
 * and direction overrides removed so it cannot be made to read as something else, and cut to a
 * length that fits on screen. Right-to-left letters stay as they are. Only for showing: what is
 * sent or replied to keeps the decoded original.
 */
export function headerDisplayText(header: string): string {
  return decodeEncodedWords(header)
    .slice(0, MAX_DISPLAY_LENGTH)
    .replace(SPACES_AND_LINE_BREAKS, " ")
    .replace(HIDDEN_CONTROLS, "")
    .trim();
}
