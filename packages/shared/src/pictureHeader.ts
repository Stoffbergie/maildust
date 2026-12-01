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
  /** Every picture in the file that a browser may decode, each with the size it declares. */
  readonly frames: ReadonlyArray<PixelSize>;
}

/** The largest side and pixel count a picture may declare and still be decoded. */
export const MAX_DECODED_SIDE = 2048;
export const MAX_DECODED_PIXELS = 2048 * 2048;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICON_SIGNATURE = [0x00, 0x00, 0x01, 0x00];
const ICON_ENTRY_BYTES = 16;
const BITMAP_CORE_HEADER_BYTES = 12;
const BITMAP_INFO_HEADER_BYTES = 40;

function startsWith(bytes: Uint8Array, signature: ReadonlyArray<number>, offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function uint16BigEndian(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function uint16LittleEndian(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function uint24LittleEndian(bytes: Uint8Array, offset: number): number {
  return uint16LittleEndian(bytes, offset) | ((bytes[offset + 2] ?? 0) << 16);
}

function uint32BigEndian(bytes: Uint8Array, offset: number): number {
  return uint16BigEndian(bytes, offset) * 0x10000 + uint16BigEndian(bytes, offset + 2);
}

function uint32LittleEndian(bytes: Uint8Array, offset: number): number {
  return uint16LittleEndian(bytes, offset) + uint16LittleEndian(bytes, offset + 2) * 0x10000;
}

function int32LittleEndian(bytes: Uint8Array, offset: number): number {
  return uint32LittleEndian(bytes, offset) | 0;
}

function hasBytes(bytes: Uint8Array, offset: number, length: number): boolean {
  return offset >= 0 && offset + length <= bytes.length;
}

/** A PNG's size from its header chunk, which must come first. */
function pngSize(bytes: Uint8Array, offset: number): PixelSize | null {
  if (!hasBytes(bytes, offset, 24) || !startsWith(bytes, PNG_SIGNATURE, offset)) return null;
  const chunkType = String.fromCharCode(...bytes.subarray(offset + 12, offset + 16));
  if (chunkType !== "IHDR") return null;
  return {
    width: uint32BigEndian(bytes, offset + 16),
    height: uint32BigEndian(bytes, offset + 20),
  };
}

function jpegSize(bytes: Uint8Array): PixelSize | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    const length = uint16BigEndian(bytes, offset + 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      return {
        width: uint16BigEndian(bytes, offset + 7),
        height: uint16BigEndian(bytes, offset + 5),
      };
    }
    offset += 2 + length;
  }
  return null;
}

function gifSize(bytes: Uint8Array): PixelSize {
  return { width: uint16LittleEndian(bytes, 6), height: uint16LittleEndian(bytes, 8) };
}

function webpSize(bytes: Uint8Array): PixelSize | null {
  const chunk = String.fromCharCode(...bytes.subarray(12, 16));
  switch (chunk) {
    case "VP8 ":
      return {
        width: uint16LittleEndian(bytes, 26) & 0x3fff,
        height: uint16LittleEndian(bytes, 28) & 0x3fff,
      };
    case "VP8L": {
      const bits =
        (bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    case "VP8X":
      return {
        width: uint24LittleEndian(bytes, 24) + 1,
        height: uint24LittleEndian(bytes, 27) + 1,
      };
    default:
      return null;
  }
}

/** A bitmap picture's size from its own header; its height counts the mask too. */
function bitmapSize(bytes: Uint8Array, offset: number): PixelSize | null {
  if (!hasBytes(bytes, offset, BITMAP_CORE_HEADER_BYTES)) return null;
  const headerBytes = uint32LittleEndian(bytes, offset);
  if (headerBytes === BITMAP_CORE_HEADER_BYTES) {
    return {
      width: uint16LittleEndian(bytes, offset + 4),
      height: Math.ceil(uint16LittleEndian(bytes, offset + 6) / 2),
    };
  }
  if (
    headerBytes < BITMAP_INFO_HEADER_BYTES ||
    !hasBytes(bytes, offset, BITMAP_INFO_HEADER_BYTES)
  ) {
    return null;
  }
  return {
    width: Math.abs(int32LittleEndian(bytes, offset + 4)),
    height: Math.ceil(Math.abs(int32LittleEndian(bytes, offset + 8)) / 2),
  };
}

/**
 * Every picture in an icon file, each sized by its own header rather than the directory, which
 * cannot state more than 256. Null when a picture lies outside the file or cannot be read.
 */
function iconFrames(bytes: Uint8Array): ReadonlyArray<PixelSize> | null {
  const count = uint16LittleEndian(bytes, 4);
  if (count === 0 || !hasBytes(bytes, 6, count * ICON_ENTRY_BYTES)) return null;
  const frames: Array<PixelSize> = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * ICON_ENTRY_BYTES;
    const dataBytes = uint32LittleEndian(bytes, entry + 8);
    const dataOffset = uint32LittleEndian(bytes, entry + 12);
    if (!hasBytes(bytes, dataOffset, Math.min(dataBytes, BITMAP_CORE_HEADER_BYTES))) return null;
    const isPng = startsWith(bytes, PNG_SIGNATURE, dataOffset);
    const size = isPng ? pngSize(bytes, dataOffset) : bitmapSize(bytes, dataOffset);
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
 * server claimed. Nothing is decoded.
 */
export function readPictureHeader(bytes: Uint8Array): DeclaredPicture | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return single("image/png", pngSize(bytes, 0));
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return single("image/jpeg", jpegSize(bytes));
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return single("image/gif", gifSize(bytes));
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return single("image/webp", webpSize(bytes));
  }
  if (startsWith(bytes, ICON_SIGNATURE)) {
    const frames = iconFrames(bytes);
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
