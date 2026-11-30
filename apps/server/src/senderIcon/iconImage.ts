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

export interface SniffedImage {
  readonly contentType: IconContentType;
  /** The largest side in pixels, or null for SVG, which scales to any size. */
  readonly pixels: number | null;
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

function pngPixels(bytes: Uint8Array): number {
  return Math.max(uint32BigEndian(bytes, 16), uint32BigEndian(bytes, 20));
}

function jpegPixels(bytes: Uint8Array): number | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    const length = uint16BigEndian(bytes, offset + 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      return Math.max(uint16BigEndian(bytes, offset + 5), uint16BigEndian(bytes, offset + 7));
    }
    offset += 2 + length;
  }
  return null;
}

function gifPixels(bytes: Uint8Array): number {
  return Math.max(uint16LittleEndian(bytes, 6), uint16LittleEndian(bytes, 8));
}

function webpPixels(bytes: Uint8Array): number | null {
  const chunk = String.fromCharCode(...bytes.subarray(12, 16));
  switch (chunk) {
    case "VP8 ":
      return Math.max(
        uint16LittleEndian(bytes, 26) & 0x3fff,
        uint16LittleEndian(bytes, 28) & 0x3fff,
      );
    case "VP8L": {
      const bits =
        (bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24);
      return Math.max((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    case "VP8X":
      return Math.max(uint24LittleEndian(bytes, 24) + 1, uint24LittleEndian(bytes, 27) + 1);
    default:
      return null;
  }
}

function icoPixels(bytes: Uint8Array): number {
  const count = uint16LittleEndian(bytes, 4);
  let largest = 0;
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    if (entry + 16 > bytes.length) break;
    const width = bytes[entry] === 0 ? 256 : (bytes[entry] ?? 0);
    const height = bytes[entry + 1] === 0 ? 256 : (bytes[entry + 1] ?? 0);
    largest = Math.max(largest, width, height);
  }
  return largest;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}

/** The image type from its first bytes, never from what the server claimed, and its size. */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: "image/png", pixels: pngPixels(bytes) };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    const pixels = jpegPixels(bytes);
    return pixels === null ? null : { contentType: "image/jpeg", pixels };
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return { contentType: "image/gif", pixels: gifPixels(bytes) };
  }
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    const pixels = webpPixels(bytes);
    return pixels === null ? null : { contentType: "image/webp", pixels };
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) {
    return { contentType: "image/x-icon", pixels: icoPixels(bytes) };
  }
  if (looksLikeSvg(bytes)) return { contentType: "image/svg+xml", pixels: null };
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
