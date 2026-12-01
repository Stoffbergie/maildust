export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** Larger than any camera makes; a file claiming more is refused rather than decoded. */
export const MAX_PICTURE_PIXELS = 120_000_000;
export const MAX_PICTURE_SIDE = 30_000;

function startsWith(bytes: Uint8Array, signature: ReadonlyArray<number>, offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function uint16(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  const first = bytes[offset] ?? 0;
  const second = bytes[offset + 1] ?? 0;
  return littleEndian ? first | (second << 8) : (first << 8) | second;
}

function uint32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  const low = uint16(bytes, offset + (littleEndian ? 0 : 2), littleEndian);
  const high = uint16(bytes, offset + (littleEndian ? 2 : 0), littleEndian);
  return high * 0x10000 + low;
}

function uint24LittleEndian(bytes: Uint8Array, offset: number): number {
  return uint16(bytes, offset, true) + (bytes[offset + 2] ?? 0) * 0x10000;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

/** Orientations 5 to 8 turn the picture a quarter, so its width and height swap. */
function isQuarterTurn(orientation: number): boolean {
  return orientation >= 5 && orientation <= 8;
}

function exifOrientation(bytes: Uint8Array, start: number, length: number): number {
  if (ascii(bytes, start, 4) !== "Exif") return 1;
  const tiff = start + 6;
  const littleEndian = ascii(bytes, tiff, 2) === "II";
  const firstDirectory = tiff + uint32(bytes, tiff + 4, littleEndian);
  const entries = uint16(bytes, firstDirectory, littleEndian);
  for (let index = 0; index < entries; index += 1) {
    const entry = firstDirectory + 2 + index * 12;
    if (entry + 12 > start + length) break;
    if (uint16(bytes, entry, littleEndian) === 0x0112) {
      return uint16(bytes, entry + 8, littleEndian);
    }
  }
  return 1;
}

function jpegSize(bytes: Uint8Array): PictureSize | null {
  let offset = 2;
  let orientation = 1;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = uint16(bytes, offset + 2, false);
    if (marker === 0xe1) orientation = exifOrientation(bytes, offset + 4, length - 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      const height = uint16(bytes, offset + 5, false);
      const width = uint16(bytes, offset + 7, false);
      return isQuarterTurn(orientation) ? { width: height, height: width } : { width, height };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(bytes: Uint8Array): PictureSize | null {
  switch (ascii(bytes, 12, 4)) {
    case "VP8 ":
      return {
        width: uint16(bytes, 26, true) & 0x3fff,
        height: uint16(bytes, 28, true) & 0x3fff,
      };
    case "VP8L": {
      const bits = uint32(bytes, 21, true);
      const width = (bits & 0x3fff) + 1;
      const height = (Math.floor(bits / 0x4000) & 0x3fff) + 1;
      return { width, height };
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

interface Box {
  readonly type: string;
  readonly start: number;
  readonly end: number;
}

function boxesIn(bytes: Uint8Array, start: number, end: number): ReadonlyArray<Box> {
  const boxes: Array<Box> = [];
  let offset = start;
  while (offset + 8 <= end && boxes.length < 256) {
    const size = uint32(bytes, offset, false);
    const type = ascii(bytes, offset + 4, 4);
    if (size < 8 || offset + size > end) break;
    boxes.push({ type, start: offset + 8, end: offset + size });
    offset += size;
  }
  return boxes;
}

function childBox(bytes: Uint8Array, parent: Box, type: string, headerBytes = 0): Box | null {
  return (
    boxesIn(bytes, parent.start + headerBytes, parent.end).find((box) => box.type === type) ?? null
  );
}

/** HEIC keeps its size in an `ispe` property and any rotation in `irot`. */
function heicSize(bytes: Uint8Array): PictureSize | null {
  const top = { type: "file", start: 0, end: bytes.length };
  const meta = childBox(bytes, top, "meta");
  if (meta === null) return null;
  const properties = childBox(bytes, meta, "iprp", 4);
  const container = properties === null ? null : childBox(bytes, properties, "ipco");
  if (container === null) return null;
  const boxes = boxesIn(bytes, container.start, container.end);
  const sizes = boxes.filter((box) => box.type === "ispe");
  const largest = sizes
    .map((box) => ({
      width: uint32(bytes, box.start + 4, false),
      height: uint32(bytes, box.start + 8, false),
    }))
    .toSorted((left, right) => right.width * right.height - left.width * left.height)[0];
  if (largest === undefined) return null;
  const rotation = boxes.find((box) => box.type === "irot");
  const quarterTurns = rotation === undefined ? 0 : (bytes[rotation.start] ?? 0) & 0x03;
  return quarterTurns % 2 === 1 ? { width: largest.height, height: largest.width } : largest;
}

function rawSize(bytes: Uint8Array): PictureSize | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { width: uint32(bytes, 16, false), height: uint32(bytes, 20, false) };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return jpegSize(bytes);
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return { width: uint16(bytes, 6, true), height: uint16(bytes, 8, true) };
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return webpSize(bytes);
  }
  if (startsWith(bytes, [0x42, 0x4d])) {
    return { width: uint32(bytes, 18, true), height: Math.abs(uint32(bytes, 22, true) | 0) };
  }
  if (ascii(bytes, 4, 4) === "ftyp") return heicSize(bytes);
  return null;
}

/** Whether the first bytes are a picture format this module knows, whatever its size. */
export function isKnownPicture(bytes: Uint8Array): boolean {
  return (
    startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWith(bytes, [0xff, 0xd8, 0xff]) ||
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) ||
    (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) ||
    startsWith(bytes, [0x42, 0x4d]) ||
    startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a]) ||
    ascii(bytes, 4, 4) === "ftyp"
  );
}

export type PictureSizeResult =
  | { readonly _tag: "known"; readonly size: PictureSize }
  | { readonly _tag: "unknown" }
  | { readonly _tag: "tooLarge" };

/**
 * The size a picture is shown at, read from its header without decoding it, after the rotation
 * the camera recorded. A picture claiming more pixels than any camera makes is too large.
 */
export function pictureSizeOf(bytes: Uint8Array): PictureSizeResult {
  const size = rawSize(bytes);
  if (size === null || size.width <= 0 || size.height <= 0) return { _tag: "unknown" };
  const tooLarge =
    size.width > MAX_PICTURE_SIDE ||
    size.height > MAX_PICTURE_SIDE ||
    size.width * size.height > MAX_PICTURE_PIXELS;
  if (tooLarge) return { _tag: "tooLarge" };
  return { _tag: "known", size };
}
