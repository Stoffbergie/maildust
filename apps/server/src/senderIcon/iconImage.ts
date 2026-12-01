export type IconContentType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/x-icon"
  | "image/svg+xml";

export interface IconImage {
  readonly bytes: Uint8Array;
  readonly contentType: IconContentType;
}

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

export interface SniffedImage {
  readonly contentType: IconContentType;
  /** The size in pixels, or null for SVG, which scales to any size. */
  readonly size: PixelSize | null;
}

const EXTENSIONS: Record<IconContentType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/x-icon": "ico",
  "image/svg+xml": "svg",
};

const CONTENT_TYPES_BY_EXTENSION = new Map(
  Object.entries(EXTENSIONS).map(([contentType, extension]) => [
    extension,
    contentType as IconContentType,
  ]),
);

export function extensionOf(contentType: IconContentType): string {
  return EXTENSIONS[contentType];
}

export function contentTypeOfExtension(extension: string): IconContentType | null {
  return CONTENT_TYPES_BY_EXTENSION.get(extension) ?? null;
}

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

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngSize(bytes: Uint8Array, offset = 0): PixelSize {
  return {
    width: uint32BigEndian(bytes, offset + 16),
    height: uint32BigEndian(bytes, offset + 20),
  };
}

function uint32LittleEndian(bytes: Uint8Array, offset: number): number {
  return uint16LittleEndian(bytes, offset) + uint16LittleEndian(bytes, offset + 2) * 0x10000;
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

/**
 * The largest picture inside an icon file, the one the app draws. A picture stored as PNG gives
 * its own size, which the directory cannot state past 256.
 */
function icoSize(bytes: Uint8Array): PixelSize {
  const count = uint16LittleEndian(bytes, 4);
  let largest: PixelSize = { width: 0, height: 0 };
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    if (entry + 16 > bytes.length) break;
    const dataOffset = uint32LittleEndian(bytes, entry + 12);
    const isPng = dataOffset + 24 <= bytes.length && startsWith(bytes, PNG_SIGNATURE, dataOffset);
    const listedWidth = bytes[entry] === 0 ? 256 : (bytes[entry] ?? 0);
    const listedHeight = bytes[entry + 1] === 0 ? 256 : (bytes[entry + 1] ?? 0);
    const size = isPng ? pngSize(bytes, dataOffset) : { width: listedWidth, height: listedHeight };
    if (size.width * size.height > largest.width * largest.height) largest = size;
  }
  return largest;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

/** The largest side and pixel count a picture may declare; the app refuses to decode more. */
export const MAX_DECODED_SIDE = 2048;
export const MAX_DECODED_PIXELS = 2048 * 2048;

/** Whether a picture of this size is small enough to decode: a tiny file can declare any size. */
export function fitsDecodeLimit(size: PixelSize): boolean {
  const longest = Math.max(size.width, size.height);
  return longest <= MAX_DECODED_SIDE && size.width * size.height <= MAX_DECODED_PIXELS;
}

/** The image type from its first bytes, never from what the server claimed, and its size. */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  if (startsWith(bytes, PNG_SIGNATURE)) {
    return { contentType: "image/png", size: pngSize(bytes) };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    const size = jpegSize(bytes);
    return size === null ? null : { contentType: "image/jpeg", size };
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return { contentType: "image/gif", size: gifSize(bytes) };
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    const size = webpSize(bytes);
    return size === null ? null : { contentType: "image/webp", size };
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) {
    return { contentType: "image/x-icon", size: icoSize(bytes) };
  }
  if (looksLikeSvg(bytes)) return { contentType: "image/svg+xml", size: null };
  return null;
}

const SVG_SCRIPT_ELEMENTS =
  /<(script|foreignObject|iframe|embed|object|audio|video)\b[\s\S]*?(<\/\1\s*>|\/>)/gi;
const SVG_EVENT_ATTRIBUTES = /\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const SVG_EXTERNAL_REFERENCES =
  /\s((?:xlink:)?href)\s*=\s*("(?!#|data:image\/)[^"]*"|'(?!#|data:image\/)[^']*')/gi;

/**
 * Strips everything from an SVG that could run script or load anything: script-capable elements,
 * event handlers and references outside the document. The route also serves it with a policy that
 * forbids script, so this is the second of two locks.
 */
export function sanitiseSvg(bytes: Uint8Array): Uint8Array | null {
  const text = new TextDecoder().decode(bytes);
  if (/<!ENTITY/i.test(text)) return null;
  const cleaned = text
    .replace(SVG_SCRIPT_ELEMENTS, "")
    .replace(SVG_EVENT_ATTRIBUTES, "")
    .replace(SVG_EXTERNAL_REFERENCES, "")
    .replace(/javascript:/gi, "");
  if (!/<svg\b/i.test(cleaned)) return null;
  return new TextEncoder().encode(cleaned);
}

const SVG_INTRINSIC_PIXELS = 512;
const SVG_ROOT = /<svg\b[^>]*>/i;
const SVG_SIZE_ATTRIBUTES = /\s(width|height)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

function svgRootNumber(root: string, name: string): number | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*["']?\\s*([\\d.]+)(px)?\\s*["'\\s>/]`, "i").exec(
    root,
  );
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function svgViewBox(root: string): PixelSize | null {
  const match = /\sviewBox\s*=\s*["']([^"']*)["']/i.exec(root);
  if (match === null) return null;
  const parts = (match[1] ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const width = parts[2] ?? 0;
  const height = parts[3] ?? 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The proportions an SVG declares on its root: its viewBox, or else its width and height. */
export function svgProportions(svg: Uint8Array): PixelSize | null {
  const root = SVG_ROOT.exec(new TextDecoder().decode(svg))?.[0];
  if (root === undefined) return null;
  const viewBox = svgViewBox(root);
  if (viewBox !== null) return viewBox;
  const width = svgRootNumber(root, "width");
  const height = svgRootNumber(root, "height");
  return width === null || height === null ? null : { width, height };
}

/**
 * An SVG draws sharp at any size but tells the app nothing about it, and many give no size at
 * all. Its root is given a large size in its own proportions, so the app draws it from as many
 * pixels as the display needs and never from a size the file made up. One whose proportions
 * cannot be read is refused.
 */
export function withIntrinsicSize(svg: Uint8Array): Uint8Array | null {
  const text = new TextDecoder().decode(svg);
  const root = SVG_ROOT.exec(text)?.[0];
  const proportions = svgProportions(svg);
  if (root === undefined || proportions === null) return null;
  const addedViewBox =
    svgViewBox(root) === null ? ` viewBox="0 0 ${proportions.width} ${proportions.height}"` : "";
  const scale = SVG_INTRINSIC_PIXELS / Math.max(proportions.width, proportions.height);
  const width = Math.max(1, Math.round(proportions.width * scale));
  const height = Math.max(1, Math.round(proportions.height * scale));
  const sized = root
    .replace(SVG_SIZE_ATTRIBUTES, "")
    .replace(/^<svg\b/i, `<svg width="${width}" height="${height}"${addedViewBox}`);
  return new TextEncoder().encode(text.replace(root, () => sized));
}
