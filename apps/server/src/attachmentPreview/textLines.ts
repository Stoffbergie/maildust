const SNIFF_BYTES = 8192;
const FIRST_LINES_BYTES = 16 * 1024;
const FIRST_LINE_COUNT = 12;
const MAX_LINE_LENGTH = 200;
const TAB = "    ";

/** Text has no NUL bytes; anything with them in its first few kilobytes is binary. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, SNIFF_BYTES);
  const isUtf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
  if (isUtf16) return true;
  return !head.includes(0);
}

/** Reads text in UTF-8, or UTF-16 when it starts with a byte-order mark, never failing. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

/** Text safe to show: tabs as spaces, and no control characters but line breaks. */
export function readableText(text: string): string {
  return text
    .replace(/^﻿/, "")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll("\t", TAB)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, "");
}

/** The first lines of a text file, each cut to a length that fits a line, trailing blanks gone. */
export function firstLinesOf(bytes: Uint8Array): ReadonlyArray<string> {
  const text = readableText(decodeText(bytes.subarray(0, FIRST_LINES_BYTES)));
  const lines = text
    .split("\n")
    .slice(0, FIRST_LINE_COUNT)
    .map((line) => line.trimEnd().slice(0, MAX_LINE_LENGTH));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines;
}
