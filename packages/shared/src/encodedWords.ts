const ENCODED_WORD = /=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi;
const HEX_PAIR = /^[0-9a-f]{2}$/i;
const NOT_BASE64 = /[^A-Za-z0-9+/]/g;
const FOLD = /\r?\n[ \t]*/g;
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
      pending.bytes.push(...bytes);
    } else {
      result += decoded(pending);
      pending = { charset, bytes };
    }
    position = match.index + match[0].length;
  }
  return result + decoded(pending) + text.slice(position);
}
