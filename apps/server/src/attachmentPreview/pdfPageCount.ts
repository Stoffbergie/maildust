// @effect-diagnostics nodeBuiltinImport:off -- Compressed cross-reference and object streams are inflated with zlib, capped.
import * as NodeZlib from "node:zlib";

import type { RandomAccess } from "./randomAccess.ts";

const MAX_READS = 48;
const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_INFLATED_BYTES = 4 * 1024 * 1024;
const MAX_SECTIONS = 16;
const MAX_PAGES = 100_000;
const TAIL_BYTES = 2048;
const XREF_TABLE_BYTES = 512 * 1024;
const OBJECT_BYTES = 64 * 1024;
const HEAD_BYTES = 1024;

/** Thrown when the allowance runs out; the count is then given up. */
const OUT_OF_BUDGET = { _tag: "OutOfBudget" } as const;

/** A fixed allowance of reads and bytes; describing a PDF stops when it runs out. */
class Budget {
  private reads = 0;
  private readBytes = 0;
  private inflatedBytes = 0;

  read(access: RandomAccess, offset: number, length: number): string {
    this.reads += 1;
    this.readBytes += length;
    if (this.reads > MAX_READS || this.readBytes > MAX_READ_BYTES) throw OUT_OF_BUDGET;
    return Buffer.from(access.read(offset, length)).toString("latin1");
  }

  inflate(stream: Buffer): Buffer {
    const room = MAX_INFLATED_BYTES - this.inflatedBytes;
    if (room <= 0) throw OUT_OF_BUDGET;
    const inflated = NodeZlib.inflateSync(stream, { maxOutputLength: room });
    this.inflatedBytes += inflated.length;
    return inflated;
  }
}

type Location =
  | { readonly _tag: "offset"; readonly offset: number }
  | { readonly _tag: "compressed"; readonly stream: number; readonly index: number };

interface Reference {
  readonly number: number;
}

/** Whether the file starts like a PDF, whatever its name says. */
export function isPdfFile(head: Uint8Array): boolean {
  return Buffer.from(head.subarray(0, HEAD_BYTES)).toString("latin1").includes("%PDF-");
}

function referenceIn(dictionary: string, key: string): Reference | null {
  const match = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dictionary);
  return match === null ? null : { number: Number(match[1]) };
}

function numberIn(dictionary: string, key: string): number | null {
  const match = new RegExp(`/${key}\\s+(\\d+)(?!\\s+\\d+\\s+R)`).exec(dictionary);
  return match === null ? null : Number(match[1]);
}

function arrayIn(dictionary: string, key: string): ReadonlyArray<number> | null {
  const match = new RegExp(`/${key}\\s*\\[([^\\]]*)\\]`).exec(dictionary);
  if (match === null) return null;
  return (match[1] ?? "")
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "")
    .map(Number);
}

/** The text of a dictionary from its opening `<<` to its matching `>>`. */
function dictionaryAt(text: string, start: number): string | null {
  const open = text.indexOf("<<", start);
  if (open < 0) return null;
  let depth = 0;
  for (let index = open; index < text.length - 1; index += 1) {
    if (text.startsWith("<<", index)) {
      depth += 1;
      index += 1;
    } else if (text.startsWith(">>", index)) {
      depth -= 1;
      index += 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return null;
}

function streamBytes(text: string, dictionaryEnd: number): Buffer | null {
  const keyword = text.indexOf("stream", dictionaryEnd);
  if (keyword < 0 || keyword - dictionaryEnd > 32) return null;
  let start = keyword + "stream".length;
  if (text[start] === "\r") start += 1;
  if (text[start] === "\n") start += 1;
  const end = text.indexOf("endstream", start);
  if (end < 0) return null;
  return Buffer.from(text.slice(start, end), "latin1");
}

/** Undoes the PNG "None", "Sub" and "Up" row filters cross-reference streams are saved with. */
function unpredicted(data: Buffer, columns: number): Buffer | null {
  const rowLength = columns + 1;
  const rows = Math.floor(data.length / rowLength);
  const output = Buffer.alloc(rows * columns);
  for (let row = 0; row < rows; row += 1) {
    const filter = data[row * rowLength] ?? 0;
    for (let column = 0; column < columns; column += 1) {
      const raw = data[row * rowLength + 1 + column] ?? 0;
      const left = column > 0 ? (output[row * columns + column - 1] ?? 0) : 0;
      const up = row > 0 ? (output[(row - 1) * columns + column] ?? 0) : 0;
      if (filter === 0) output[row * columns + column] = raw;
      else if (filter === 1) output[row * columns + column] = (raw + left) & 0xff;
      else if (filter === 2) output[row * columns + column] = (raw + up) & 0xff;
      else return null;
    }
  }
  return output;
}

function readField(data: Buffer, offset: number, width: number): number {
  let value = 0;
  for (let index = 0; index < width; index += 1) value = value * 256 + (data[offset + index] ?? 0);
  return value;
}

interface Section {
  readonly root: Reference | null;
  readonly previous: number | null;
  readonly streamSection: number | null;
}

class PdfReader {
  private readonly locations = new Map<number, Location>();
  private readonly access: RandomAccess;
  private readonly budget: Budget;

  constructor(access: RandomAccess, budget: Budget) {
    this.access = access;
    this.budget = budget;
  }

  private remember(number: number, location: Location) {
    if (!this.locations.has(number)) this.locations.set(number, location);
  }

  private tableSection(text: string): Section {
    const lines = text.split(/\r\n|\r|\n/);
    let line = 1;
    while (line < lines.length) {
      const header = /^\s*(\d+)\s+(\d+)\s*$/.exec(lines[line] ?? "");
      if (header === null) break;
      const first = Number(header[1]);
      const count = Number(header[2]);
      for (let entry = 0; entry < count; entry += 1) {
        const fields = /^(\d{10})\s+(\d{5})\s+([nf])/.exec((lines[line + 1 + entry] ?? "").trim());
        if (fields?.[3] === "n")
          this.remember(first + entry, { _tag: "offset", offset: Number(fields[1]) });
      }
      line += 1 + count;
    }
    const trailerAt = text.indexOf("trailer");
    const trailer = trailerAt < 0 ? null : dictionaryAt(text, trailerAt);
    if (trailer === null) return { root: null, previous: null, streamSection: null };
    return {
      root: referenceIn(trailer, "Root"),
      previous: numberIn(trailer, "Prev"),
      streamSection: numberIn(trailer, "XRefStm"),
    };
  }

  private streamSection(text: string): Section | null {
    const dictionary = dictionaryAt(text, 0);
    if (dictionary === null || !/\/Type\s*\/XRef/.test(dictionary)) return null;
    const widths = arrayIn(dictionary, "W");
    const size = numberIn(dictionary, "Size");
    if (widths === null || widths.length !== 3 || size === null) return null;
    const raw = streamBytes(text, text.indexOf(dictionary) + dictionary.length);
    if (raw === null) return null;
    let data = /\/FlateDecode/.test(dictionary) ? this.budget.inflate(raw) : raw;
    const predictor = numberIn(dictionary, "Predictor") ?? 1;
    const rowWidth = (widths[0] ?? 0) + (widths[1] ?? 0) + (widths[2] ?? 0);
    if (predictor >= 10) {
      const undone = unpredicted(data, numberIn(dictionary, "Columns") ?? rowWidth);
      if (undone === null) return null;
      data = undone;
    }
    const index = arrayIn(dictionary, "Index") ?? [0, size];
    let row = 0;
    for (let pair = 0; pair + 1 < index.length; pair += 2) {
      const first = index[pair] ?? 0;
      const count = index[pair + 1] ?? 0;
      for (let entry = 0; entry < count; entry += 1) {
        const offset = row * rowWidth;
        row += 1;
        if (offset + rowWidth > data.length) break;
        const type = (widths[0] ?? 0) === 0 ? 1 : readField(data, offset, widths[0] ?? 0);
        const second = readField(data, offset + (widths[0] ?? 0), widths[1] ?? 0);
        const third = readField(data, offset + (widths[0] ?? 0) + (widths[1] ?? 0), widths[2] ?? 0);
        if (type === 1) this.remember(first + entry, { _tag: "offset", offset: second });
        if (type === 2)
          this.remember(first + entry, { _tag: "compressed", stream: second, index: third });
      }
    }
    return {
      root: referenceIn(dictionary, "Root"),
      previous: numberIn(dictionary, "Prev"),
      streamSection: null,
    };
  }

  /** Reads the cross-reference sections from the newest back, so newer objects win. */
  readSections(): Reference | null {
    const tail = this.budget.read(
      this.access,
      Math.max(0, this.access.size - TAIL_BYTES),
      TAIL_BYTES,
    );
    const starts = [...tail.matchAll(/startxref\s+(\d+)/g)];
    let next: number | null = Number(starts.at(-1)?.[1] ?? Number.NaN);
    let root: Reference | null = null;
    const queue: Array<number> = [];
    for (
      let section = 0;
      section < MAX_SECTIONS && next !== null && Number.isFinite(next);
      section += 1
    ) {
      const text = this.budget.read(this.access, next, XREF_TABLE_BYTES);
      const found = /^\s*xref/.test(text) ? this.tableSection(text) : this.streamSection(text);
      if (found === null) return root;
      root ??= found.root;
      if (found.streamSection !== null) queue.push(found.streamSection);
      next = queue.shift() ?? found.previous;
    }
    return root;
  }

  private objectAtOffset(number: number, offset: number): string | null {
    const text = this.budget.read(this.access, offset, OBJECT_BYTES);
    const header = new RegExp(`^\\s*${number}\\s+\\d+\\s+obj`).exec(text);
    if (header === null) return null;
    const end = text.indexOf("endobj", header[0].length);
    return text.slice(header[0].length, end < 0 ? text.length : end);
  }

  private objectInStream(stream: number, index: number): string | null {
    const location = this.locations.get(stream);
    if (location?._tag !== "offset") return null;
    const text = this.objectAtOffset(stream, location.offset);
    if (text === null) return null;
    const dictionary = dictionaryAt(text, 0);
    if (dictionary === null || !/\/FlateDecode/.test(dictionary)) return null;
    const raw = streamBytes(text, text.indexOf(dictionary) + dictionary.length);
    const count = numberIn(dictionary, "N");
    const first = numberIn(dictionary, "First");
    if (raw === null || count === null || first === null || index >= count) return null;
    const content = this.budget.inflate(raw).toString("latin1");
    const pairs = content.slice(0, first).trim().split(/\s+/).map(Number);
    const start = pairs[index * 2 + 1];
    if (start === undefined) return null;
    const end = pairs[index * 2 + 3];
    return content.slice(first + start, end === undefined ? content.length : first + end);
  }

  object(reference: Reference): string | null {
    const location = this.locations.get(reference.number);
    if (location === undefined) return null;
    if (location._tag === "offset") return this.objectAtOffset(reference.number, location.offset);
    return this.objectInStream(location.stream, location.index);
  }
}

function pageCountFrom(reader: PdfReader, root: Reference): number | null {
  const catalog = reader.object(root);
  const pagesReference = catalog === null ? null : referenceIn(catalog, "Pages");
  const pages = pagesReference === null ? null : reader.object(pagesReference);
  if (pages === null) return null;
  const direct = numberIn(pages, "Count");
  if (direct !== null) return direct;
  const indirect = referenceIn(pages, "Count");
  const value = indirect === null ? null : reader.object(indirect);
  return value === null ? null : Number(value.trim()) || null;
}

/**
 * How many pages a PDF has, read from its active page tree: the newest cross-reference section,
 * then older ones for objects it did not change, then the catalogue and the root of the page
 * tree. It reads only what that path needs, within a fixed allowance of reads and bytes, and
 * answers null when the count cannot be resolved inside it, such as for an encrypted file.
 */
export function pdfPageCount(access: RandomAccess): number | null {
  if (!isPdfFile(access.read(0, HEAD_BYTES))) return null;
  const reader = new PdfReader(access, new Budget());
  try {
    const root = reader.readSections();
    if (root === null) return null;
    const count = pageCountFrom(reader, root);
    return count !== null && count > 0 && count <= MAX_PAGES ? count : null;
  } catch {
    return null;
  }
}
