// @effect-diagnostics nodeBuiltinImport:off -- Compressed object streams are inflated with zlib, capped.
import * as NodeZlib from "node:zlib";

const MAX_SCANNED_BYTES = 64 * 1024 * 1024;
const MAX_INFLATED_BYTES = 8 * 1024 * 1024;
const MAX_OBJECT_STREAMS = 400;
const MAX_PAGES = 100_000;
const DICTIONARY_SEARCH_BYTES = 4096;

const PAGES_PATTERN = /\/Type\s*\/Pages(?![A-Za-z])/g;
const COUNT_PATTERN = /\/Count\s+(\d+)/;
const LINEARIZED_PATTERN = /\/Linearized\s[^>]*?\/N\s+(\d+)/;
const OBJECT_STREAM_PATTERN = /\/Type\s*\/ObjStm(?![A-Za-z])/g;

/** Whether the file starts like a PDF, whatever its name says. */
export function isPdfFile(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 1024))
    .toString("latin1")
    .includes("%PDF-");
}

interface Dictionary {
  readonly text: string;
  readonly end: number;
}

/** The dictionary around a position: from its `<<` to the matching `>>`, nested ones included. */
function enclosingDictionary(text: string, position: number): Dictionary | null {
  let depth = 0;
  let start = -1;
  const searchFrom = Math.max(0, position - DICTIONARY_SEARCH_BYTES);
  for (let index = position; index > searchFrom; index -= 1) {
    if (text.startsWith(">>", index - 1)) {
      depth += 1;
      index -= 1;
    } else if (text.startsWith("<<", index - 1)) {
      if (depth === 0) {
        start = index - 1;
        break;
      }
      depth -= 1;
      index -= 1;
    }
  }
  if (start < 0) return null;
  depth = 0;
  const searchTo = Math.min(text.length, position + DICTIONARY_SEARCH_BYTES);
  for (let index = start; index < searchTo - 1; index += 1) {
    if (text.startsWith("<<", index)) {
      depth += 1;
      index += 1;
    } else if (text.startsWith(">>", index)) {
      depth -= 1;
      index += 1;
      if (depth === 0) return { text: text.slice(start, index + 1), end: index + 1 };
    }
  }
  return null;
}

/** The root of the page tree counts every page; inner nodes count fewer, so the largest wins. */
function largestPageTreeCount(text: string): number {
  let largest = 0;
  for (const match of text.matchAll(PAGES_PATTERN)) {
    const dictionary = enclosingDictionary(text, match.index);
    if (dictionary === null) continue;
    const count = Number(COUNT_PATTERN.exec(dictionary.text)?.[1] ?? 0);
    if (count > largest && count <= MAX_PAGES) largest = count;
  }
  return largest;
}

function streamAfter(bytes: Buffer, text: string, dictionaryEnd: number): Buffer | null {
  const keyword = text.indexOf("stream", dictionaryEnd);
  if (keyword < 0 || keyword - dictionaryEnd > 64) return null;
  let start = keyword + "stream".length;
  if (text[start] === "\r") start += 1;
  if (text[start] === "\n") start += 1;
  const end = text.indexOf("endstream", start);
  if (end < 0) return null;
  return bytes.subarray(start, end);
}

function inflated(stream: Buffer): string | null {
  try {
    return NodeZlib.inflateSync(stream, { maxOutputLength: MAX_INFLATED_BYTES }).toString("latin1");
  } catch {
    return null;
  }
}

function countInObjectStreams(bytes: Buffer, text: string): number {
  let largest = 0;
  let streams = 0;
  for (const match of text.matchAll(OBJECT_STREAM_PATTERN)) {
    if (streams >= MAX_OBJECT_STREAMS) break;
    streams += 1;
    const dictionary = enclosingDictionary(text, match.index);
    if (dictionary === null || !dictionary.text.includes("/FlateDecode")) continue;
    const stream = streamAfter(bytes, text, dictionary.end);
    if (stream === null) continue;
    const content = inflated(stream);
    if (content === null) continue;
    largest = Math.max(largest, largestPageTreeCount(content));
  }
  return largest;
}

/**
 * How many pages a PDF has, read from its page tree without rendering it: from the linearised
 * header when there is one, then the page tree in plain objects, then inside compressed object
 * streams. Null when it cannot be told, such as for an encrypted file.
 */
export function pdfPageCount(source: Uint8Array): number | null {
  if (!isPdfFile(source)) return null;
  const bytes = Buffer.from(
    source.buffer,
    source.byteOffset,
    Math.min(source.length, MAX_SCANNED_BYTES),
  );
  const text = bytes.toString("latin1");
  const linearized = Number(LINEARIZED_PATTERN.exec(text.slice(0, 2048))?.[1] ?? 0);
  if (linearized > 0 && linearized <= MAX_PAGES) return linearized;
  const plain = largestPageTreeCount(text);
  if (plain > 0) return plain;
  const compressed = countInObjectStreams(bytes, text);
  return compressed > 0 ? compressed : null;
}
