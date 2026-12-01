export type PictureType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/x-icon"
  | "image/svg+xml";

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

export interface DeclaredPicture {
  readonly contentType: PictureType;
  /** The size it is drawn at: its own, an icon file's largest picture, or null for SVG. */
  readonly size: PixelSize | null;
  /** Every size in the file that a browser may decode at, each as declared. */
  readonly frames: ReadonlyArray<PixelSize>;
}

/** The most bytes a sender picture may have, wherever it comes from. */
export const MAX_PICTURE_BYTES = 512 * 1024;
/** The largest side and pixel count a picture may declare and still be decoded. */
export const MAX_DECODED_SIDE = 2048;
export const MAX_DECODED_PIXELS = 2048 * 2048;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_HEADER_BYTES = 24;
const PNG_HEADER_CHUNK_BYTES = 13;
const ICON_SIGNATURE = [0x00, 0x00, 0x01, 0x00];
const ICON_ENTRY_BYTES = 16;
const BITMAP_CORE_HEADER_BYTES = 12;
const BITMAP_INFO_HEADER_BYTES = 40;
const GIF_HEADER_BYTES = 13;
const GIF_IMAGE_DESCRIPTOR_BYTES = 10;
const GIF_EXTENSION = 0x21;
const GIF_IMAGE = 0x2c;
const GIF_TRAILER = 0x3b;
const WEBP_ANIMATION_FLAG = 0x02;

/**
 * A stretch of the file that every read must stay inside: the whole file, or one picture of an
 * icon file as its directory declares it. A read past the end is not attempted.
 */
class Span {
  readonly bytes: Uint8Array;
  readonly start: number;
  readonly end: number;

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes;
    this.start = start;
    this.end = end;
  }

  /** Whether `length` bytes at `offset` from the start lie inside. */
  has(offset: number, length: number): boolean {
    return offset >= 0 && length >= 0 && this.start + offset + length <= this.end;
  }

  byte(offset: number): number {
    return this.bytes[this.start + offset] ?? 0;
  }

  startsWith(signature: ReadonlyArray<number>, offset = 0): boolean {
    if (!this.has(offset, signature.length)) return false;
    return signature.every((value, index) => this.byte(offset + index) === value);
  }

  text(offset: number, length: number): string {
    return String.fromCharCode(
      ...this.bytes.subarray(this.start + offset, this.start + offset + length),
    );
  }

  uint16BigEndian(offset: number): number {
    return (this.byte(offset) << 8) | this.byte(offset + 1);
  }

  uint16LittleEndian(offset: number): number {
    return this.byte(offset) | (this.byte(offset + 1) << 8);
  }

  uint24LittleEndian(offset: number): number {
    return this.uint16LittleEndian(offset) | (this.byte(offset + 2) << 16);
  }

  uint32BigEndian(offset: number): number {
    return this.uint16BigEndian(offset) * 0x10000 + this.uint16BigEndian(offset + 2);
  }

  uint32LittleEndian(offset: number): number {
    return this.uint16LittleEndian(offset) + this.uint16LittleEndian(offset + 2) * 0x10000;
  }

  int32LittleEndian(offset: number): number {
    return this.uint32LittleEndian(offset) | 0;
  }
}

/** A PNG's size from its header chunk, which must come first and be whole. */
function pngSize(span: Span): PixelSize | null {
  if (!span.startsWith(PNG_SIGNATURE) || !span.has(0, PNG_HEADER_BYTES)) return null;
  if (span.uint32BigEndian(8) !== PNG_HEADER_CHUNK_BYTES || span.text(12, 4) !== "IHDR")
    return null;
  return { width: span.uint32BigEndian(16), height: span.uint32BigEndian(20) };
}

/** A JPEG's size from its first frame header, read segment by segment. */
function jpegSize(span: Span): PixelSize | null {
  let offset = 2;
  while (span.has(offset, 4)) {
    if (span.byte(offset) !== 0xff) return null;
    const marker = span.byte(offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = span.uint16BigEndian(offset + 2);
    if (length < 2 || !span.has(offset + 2, length) || marker === 0xda) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      if (length < 7) return null;
      return { width: span.uint16BigEndian(offset + 7), height: span.uint16BigEndian(offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

/** The offset after a run of GIF sub-blocks, or null when the run is cut off. */
function afterGifSubBlocks(span: Span, offset: number): number | null {
  let position = offset;
  while (span.has(position, 1)) {
    const size = span.byte(position);
    if (size === 0) return position + 1;
    position += 1 + size;
  }
  return null;
}

function gifColourTableBytes(packed: number): number {
  const hasTable = (packed & 0x80) !== 0;
  return hasTable ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
}

/**
 * A GIF's canvas and its one picture, read block by block. An animated GIF, with more than one
 * picture, is refused: a sender icon does not move.
 */
function gifFrames(span: Span): ReadonlyArray<PixelSize> | null {
  if (!span.has(0, GIF_HEADER_BYTES)) return null;
  const canvas = { width: span.uint16LittleEndian(6), height: span.uint16LittleEndian(8) };
  let offset = GIF_HEADER_BYTES + gifColourTableBytes(span.byte(10));
  let picture: PixelSize | null = null;
  while (span.has(offset, 1)) {
    const block = span.byte(offset);
    if (block === GIF_TRAILER) break;
    if (block === GIF_EXTENSION) {
      if (!span.has(offset, 2)) return null;
      const next = afterGifSubBlocks(span, offset + 2);
      if (next === null) return null;
      offset = next;
      continue;
    }
    if (block !== GIF_IMAGE || picture !== null) return null;
    if (!span.has(offset, GIF_IMAGE_DESCRIPTOR_BYTES + 1)) return null;
    picture = {
      width: span.uint16LittleEndian(offset + 5),
      height: span.uint16LittleEndian(offset + 7),
    };
    const imageData =
      offset + GIF_IMAGE_DESCRIPTOR_BYTES + gifColourTableBytes(span.byte(offset + 9));
    if (!span.has(imageData, 1)) return null;
    const next = afterGifSubBlocks(span, imageData + 1);
    if (next === null) return null;
    offset = next;
  }
  return picture === null ? null : [canvas, picture];
}

/**
 * A WebP's size from its first chunk, which must lie wholly inside the file as its own header
 * says. An animated WebP is refused: a sender icon does not move.
 */
function webpSize(span: Span): PixelSize | null {
  if (!span.has(0, 20) || !span.has(8, span.uint32LittleEndian(4))) return null;
  const chunk = span.text(12, 4);
  const chunkBytes = span.uint32LittleEndian(16);
  if (!span.has(20, chunkBytes)) return null;
  switch (chunk) {
    case "VP8 ":
      if (chunkBytes < 10 || !span.startsWith([0x9d, 0x01, 0x2a], 23)) return null;
      return {
        width: span.uint16LittleEndian(26) & 0x3fff,
        height: span.uint16LittleEndian(28) & 0x3fff,
      };
    case "VP8L": {
      if (chunkBytes < 5 || span.byte(20) !== 0x2f) return null;
      const bits = span.uint32LittleEndian(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X":
      if (chunkBytes < 10 || (span.byte(20) & WEBP_ANIMATION_FLAG) !== 0) return null;
      return { width: span.uint24LittleEndian(24) + 1, height: span.uint24LittleEndian(27) + 1 };
    default:
      return null;
  }
}

/** A bitmap picture's size from its own header; its height counts the mask too. */
function bitmapSize(span: Span): PixelSize | null {
  if (!span.has(0, BITMAP_CORE_HEADER_BYTES)) return null;
  const headerBytes = span.uint32LittleEndian(0);
  if (headerBytes === BITMAP_CORE_HEADER_BYTES) {
    return { width: span.uint16LittleEndian(4), height: Math.ceil(span.uint16LittleEndian(6) / 2) };
  }
  if (headerBytes < BITMAP_INFO_HEADER_BYTES || !span.has(0, BITMAP_INFO_HEADER_BYTES)) return null;
  return {
    width: Math.abs(span.int32LittleEndian(4)),
    height: Math.ceil(Math.abs(span.int32LittleEndian(8)) / 2),
  };
}

/**
 * Every picture in an icon file, each sized by its own header, read only within the span its
 * directory entry declares, which must lie inside the file. Null when any cannot be read.
 */
function iconFrames(file: Span): ReadonlyArray<PixelSize> | null {
  const count = file.uint16LittleEndian(4);
  if (count === 0 || !file.has(6, count * ICON_ENTRY_BYTES)) return null;
  const frames: Array<PixelSize> = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * ICON_ENTRY_BYTES;
    const dataBytes = file.uint32LittleEndian(entry + 8);
    const dataOffset = file.uint32LittleEndian(entry + 12);
    if (!file.has(dataOffset, dataBytes)) return null;
    const picture = new Span(
      file.bytes,
      file.start + dataOffset,
      file.start + dataOffset + dataBytes,
    );
    const size = picture.startsWith(PNG_SIGNATURE) ? pngSize(picture) : bitmapSize(picture);
    if (size === null) return null;
    frames.push(size);
  }
  return frames;
}

function largest(frames: ReadonlyArray<PixelSize>): PixelSize {
  let found: PixelSize = { width: 0, height: 0 };
  for (const frame of frames) {
    if (frame.width * frame.height > found.width * found.height) found = frame;
  }
  return found;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

function single(contentType: PictureType, size: PixelSize | null): DeclaredPicture | null {
  if (size === null) return null;
  return { contentType, size, frames: [size] };
}

/**
 * A picture's type and the sizes it declares, read from its first bytes and never from what a
 * server claimed. Nothing is decoded, every read stays inside the file, and a picture whose
 * sizes cannot be read in full is refused.
 */
export function readPictureHeader(bytes: Uint8Array): DeclaredPicture | null {
  const file = new Span(bytes, 0, bytes.length);
  if (file.startsWith(PNG_SIGNATURE)) return single("image/png", pngSize(file));
  if (file.startsWith([0xff, 0xd8, 0xff])) return single("image/jpeg", jpegSize(file));
  if (file.startsWith([0x47, 0x49, 0x46, 0x38])) {
    const frames = gifFrames(file);
    if (frames === null) return null;
    return { contentType: "image/gif", size: frames[0] ?? null, frames };
  }
  if (file.startsWith([0x52, 0x49, 0x46, 0x46]) && file.startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
    return single("image/webp", webpSize(file));
  }
  if (file.startsWith(ICON_SIGNATURE)) {
    const frames = iconFrames(file);
    return frames === null ? null : { contentType: "image/x-icon", size: largest(frames), frames };
  }
  if (looksLikeSvg(bytes)) return { contentType: "image/svg+xml", size: null, frames: [] };
  return null;
}

/** Whether every picture in the file is small enough to decode: a tiny file can declare any size. */
export function fitsDecodeLimit(picture: DeclaredPicture): boolean {
  return picture.frames.every(
    (frame) =>
      Math.max(frame.width, frame.height) <= MAX_DECODED_SIDE &&
      frame.width * frame.height <= MAX_DECODED_PIXELS,
  );
}
