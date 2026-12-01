// @effect-diagnostics nodeBuiltinImport:off -- A picture inside a zip package is inflated with zlib, capped.
import * as NodeZlib from "node:zlib";

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const MAX_COMMENT_BYTES = 65_535;
const MAX_ENTRIES = 5_000;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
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

function endOfDirectory(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - 22 - MAX_COMMENT_BYTES);
  for (let offset = bytes.length - 22; offset >= lowest; offset -= 1) {
    if (readUint32(bytes, offset) === END_OF_DIRECTORY) return offset;
  }
  return -1;
}

interface Entry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localHeader: number;
}

function directoryEntries(bytes: Buffer): ReadonlyArray<Entry> {
  const end = endOfDirectory(bytes);
  if (end < 0) return [];
  const count = Math.min(readUint16(bytes, end + 10), MAX_ENTRIES);
  let offset = readUint32(bytes, end + 16);
  const entries: Array<Entry> = [];
  for (let index = 0; index < count; index += 1) {
    if (readUint32(bytes, offset) !== DIRECTORY_ENTRY) break;
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    entries.push({
      method: readUint16(bytes, offset + 10),
      compressedSize: readUint32(bytes, offset + 20),
      size: readUint32(bytes, offset + 24),
      localHeader: readUint32(bytes, offset + 42),
      name: bytes.toString("utf8", offset + 46, offset + 46 + nameLength),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryBytes(bytes: Buffer, entry: Entry): Uint8Array | null {
  if (entry.size > MAX_PICTURE_BYTES || entry.compressedSize > MAX_PICTURE_BYTES) return null;
  if (readUint32(bytes, entry.localHeader) !== LOCAL_HEADER) return null;
  const start =
    entry.localHeader +
    30 +
    readUint16(bytes, entry.localHeader + 26) +
    readUint16(bytes, entry.localHeader + 28);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === STORED) return data;
  if (entry.method !== DEFLATED) return null;
  try {
    return NodeZlib.inflateRawSync(data, { maxOutputLength: MAX_PICTURE_BYTES });
  } catch {
    return null;
  }
}

/** Whether the bytes are a zip archive, which every modern office document is. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * The picture of its first page a document package carries, when the app that saved it kept one:
 * Pages, Numbers and Keynote always do, Office and OpenDocument files sometimes.
 */
export function packagePicture(source: Uint8Array): Uint8Array | null {
  if (!isZip(source)) return null;
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  const entries = directoryEntries(bytes);
  for (const name of PICTURE_ENTRIES) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (entry === undefined) continue;
    const picture = entryBytes(bytes, entry);
    if (picture !== null && picture.length > 0) return picture;
  }
  return null;
}
