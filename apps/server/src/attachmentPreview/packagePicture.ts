// @effect-diagnostics nodeBuiltinImport:off -- A picture inside a zip package is inflated with zlib, capped.
import * as NodeZlib from "node:zlib";

import type { RandomAccess } from "./randomAccess.ts";

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_BYTES = 22;
const MAX_COMMENT_BYTES = 65_535;
const MAX_DIRECTORY_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 5_000;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const LOCAL_HEADER_BYTES = 30;
const STORED = 0;
const DEFLATED = 8;

/** Where Pages, Numbers, Keynote, Office and OpenDocument files keep a picture of the first page. */
const PICTURE_ENTRIES = [
  "preview.jpg",
  "QuickLook/Thumbnail.jpg",
  "QuickLook/Preview.jpg",
  "docProps/thumbnail.jpeg",
  "docProps/thumbnail.jpg",
  "docProps/thumbnail.png",
  "Thumbnails/thumbnail.png",
];

function readUint16(bytes: Buffer, offset: number): number {
  return offset + 2 <= bytes.length ? bytes.readUInt16LE(offset) : 0;
}

function readUint32(bytes: Buffer, offset: number): number {
  return offset + 4 <= bytes.length ? bytes.readUInt32LE(offset) : 0;
}

function slice(access: RandomAccess, offset: number, length: number): Buffer {
  const bytes = access.read(offset, length);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

interface Entry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localHeader: number;
}

/** The central directory, found from the end record within the last 64 KiB of the file. */
function directoryEntries(access: RandomAccess): ReadonlyArray<Entry> {
  const tailLength = Math.min(access.size, END_RECORD_BYTES + MAX_COMMENT_BYTES);
  const tailStart = access.size - tailLength;
  const tail = slice(access, tailStart, tailLength);
  let end = -1;
  for (let offset = tail.length - END_RECORD_BYTES; offset >= 0; offset -= 1) {
    if (readUint32(tail, offset) === END_OF_DIRECTORY) {
      end = offset;
      break;
    }
  }
  if (end < 0) return [];
  const count = Math.min(readUint16(tail, end + 10), MAX_ENTRIES);
  const directoryLength = readUint32(tail, end + 12);
  const directoryStart = readUint32(tail, end + 16);
  if (directoryLength > MAX_DIRECTORY_BYTES) return [];
  const directory = slice(access, directoryStart, directoryLength);
  const entries: Array<Entry> = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    if (readUint32(directory, offset) !== DIRECTORY_ENTRY) break;
    const nameLength = readUint16(directory, offset + 28);
    const extraLength = readUint16(directory, offset + 30);
    const commentLength = readUint16(directory, offset + 32);
    entries.push({
      method: readUint16(directory, offset + 10),
      compressedSize: readUint32(directory, offset + 20),
      size: readUint32(directory, offset + 24),
      localHeader: readUint32(directory, offset + 42),
      name: directory.toString("utf8", offset + 46, offset + 46 + nameLength),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryBytes(access: RandomAccess, entry: Entry): Uint8Array | null {
  if (entry.size > MAX_PICTURE_BYTES || entry.compressedSize > MAX_PICTURE_BYTES) return null;
  const header = slice(access, entry.localHeader, LOCAL_HEADER_BYTES);
  if (readUint32(header, 0) !== LOCAL_HEADER) return null;
  const start =
    entry.localHeader + LOCAL_HEADER_BYTES + readUint16(header, 26) + readUint16(header, 28);
  const data = slice(access, start, entry.compressedSize);
  if (entry.method === STORED) return data;
  if (entry.method !== DEFLATED) return null;
  try {
    return NodeZlib.inflateRawSync(data, { maxOutputLength: MAX_PICTURE_BYTES });
  } catch {
    return null;
  }
}

/** Whether the file starts like a zip archive, which every modern office document is. */
export function isZip(head: Uint8Array): boolean {
  return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

/**
 * The picture of its first page a document package carries, when the app that saved it kept one:
 * Pages, Numbers and Keynote always do, Office and OpenDocument files sometimes. Only the end
 * record, the central directory and that one entry are read.
 */
export function packagePicture(access: RandomAccess): Uint8Array | null {
  if (!isZip(access.read(0, 4))) return null;
  const entries = directoryEntries(access);
  for (const name of PICTURE_ENTRIES) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (entry === undefined) continue;
    const picture = entryBytes(access, entry);
    if (picture !== null && picture.length > 0) return picture;
  }
  return null;
}
