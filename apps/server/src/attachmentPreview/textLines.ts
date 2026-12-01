import { readTableRecords, type TableDelimiter } from "@mailbridge/shared/tableRecords";

const SNIFF_BYTES = 8192;
export const FIRST_LINES_BYTES = 16 * 1024;
const FIRST_LINE_COUNT = 12;
const MAX_LINE_LENGTH = 200;
const FIRST_ROWS = { maxRows: 12, maxColumns: 12, maxCellLength: 80, maxCells: 144 };
const TAB = "    ";
const BYTE_ORDER_MARK = /^﻿/;
const HIDDEN_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;

/** Text has no NUL bytes; anything with them in its first few kilobytes is binary. */
export function looksLikeText(head: Uint8Array): boolean {
  const sniffed = head.subarray(0, SNIFF_BYTES);
  const isUtf16 =
    (sniffed[0] === 0xff && sniffed[1] === 0xfe) || (sniffed[0] === 0xfe && sniffed[1] === 0xff);
  if (isUtf16) return true;
  return !sniffed.includes(0);
}

/** Reads text in UTF-8, or UTF-16 when it starts with a byte-order mark, never failing. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Text safe to show: one kind of line break, and no control or direction-changing characters.
 * Tabs stay, so a tab-separated file keeps its columns; the reader draws them at its own width.
 */
export function readableText(text: string): string {
  return text
    .replace(BYTE_ORDER_MARK, "")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(HIDDEN_CHARACTERS, "");
}

/** The first lines of a text file, tabs as spaces, each cut to a length that fits a line. */
export function firstLinesOf(head: Uint8Array): ReadonlyArray<string> {
  const text = readableText(decodeText(head.subarray(0, FIRST_LINES_BYTES)));
  const lines = text
    .split("\n")
    .slice(0, FIRST_LINE_COUNT)
    .map((line) => line.replaceAll("\t", TAB).trimEnd().slice(0, MAX_LINE_LENGTH));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * The first records of a CSV or TSV file, read quote-aware before any whitespace is touched, so
 * a quoted cell with a line break stays one cell and tabs still separate columns. A record cut
 * off by the end of the bytes read is left out.
 */
export function firstRowsOf(
  head: Uint8Array,
  isWhole: boolean,
  delimiter: TableDelimiter | null,
): ReadonlyArray<ReadonlyArray<string>> {
  const text = decodeText(head.subarray(0, FIRST_LINES_BYTES))
    .replace(BYTE_ORDER_MARK, "")
    .replace(HIDDEN_CHARACTERS, "");
  const records = readTableRecords(text, FIRST_ROWS, delimiter);
  const lastMayBeCut = !isWhole && records.rows.length < FIRST_ROWS.maxRows;
  const rows = lastMayBeCut ? records.rows.slice(0, -1) : records.rows;
  return rows.map((row) => row.map((cell) => cell.replace(/\s+/g, " ").trim()));
}
