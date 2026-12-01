import { Parser } from "htmlparser2";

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

const SVG_INTRINSIC_PIXELS = 512;
const SVG_READ_STEP = 16 * 1024;
const MAX_LENGTH_TEXT = 64;
const MAX_VIEW_BOX_TEXT = 256;
const SVG_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const PIXELS_PER_UNIT: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};
const SCRIPT_CAPABLE_ELEMENTS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "embed",
  "object",
  "audio",
  "video",
  "handler",
  "listener",
]);
const REFERENCE_ATTRIBUTES = new Set(["href", "xlink:href"]);

function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1).toLowerCase();
}

function svgNumber(text: string): number | null {
  if (!SVG_NUMBER.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** An absolute SVG length in pixels; percentages, font-relative units and junk are unknown. */
function lengthInPixels(value: string | undefined): number | null {
  if (value === undefined || value.length > MAX_LENGTH_TEXT) return null;
  const text = value.trim();
  let unitStart = text.length;
  while (unitStart > 0 && /[a-z%]/i.test(text[unitStart - 1] ?? "")) unitStart -= 1;
  const pixelsPerUnit = PIXELS_PER_UNIT[text.slice(unitStart).toLowerCase()];
  const amount = svgNumber(text.slice(0, unitStart));
  if (pixelsPerUnit === undefined || amount === null) return null;
  const pixels = amount * pixelsPerUnit;
  return Number.isFinite(pixels) && pixels > 0 ? pixels : null;
}

function viewBoxSize(value: string | undefined): PixelSize | null {
  if (value === undefined || value.length > MAX_VIEW_BOX_TEXT) return null;
  const parts = value
    .trim()
    .split(/[\s,]+/)
    .map(svgNumber);
  if (parts.length !== 4 || parts.some((part) => part === null)) return null;
  const width = parts[2] ?? 0;
  const height = parts[3] ?? 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The shape a root element declares: its viewBox, or else its absolute width and height. */
function rootProportions(attributes: Readonly<Record<string, string>>): PixelSize | null {
  const viewBox = viewBoxSize(attributes["viewBox"]);
  if (viewBox !== null) return viewBox;
  const width = lengthInPixels(attributes["width"]);
  const height = lengthInPixels(attributes["height"]);
  return width === null || height === null ? null : { width, height };
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function isSafeAttribute(name: string, value: string): boolean {
  const lowered = name.toLowerCase();
  if (lowered.startsWith("on")) return false;
  if (/javascript:/i.test(value)) return false;
  if (REFERENCE_ATTRIBUTES.has(lowered))
    return value.startsWith("#") || value.startsWith("data:image/");
  return true;
}

function startTag(name: string, attributes: ReadonlyArray<readonly [string, string]>): string {
  const written = attributes.map(
    ([attribute, value]) => ` ${attribute}="${escapeAttribute(value)}"`,
  );
  return `<${name}${written.join("")}>`;
}

/** The root's attributes with a large size in its own proportions, and a viewBox to keep them. */
function sizedRootAttributes(
  attributes: Readonly<Record<string, string>>,
  proportions: PixelSize,
): Array<readonly [string, string]> {
  const scale = SVG_INTRINSIC_PIXELS / Math.max(proportions.width, proportions.height);
  const width = Math.max(1, Math.round(proportions.width * scale));
  const height = Math.max(1, Math.round(proportions.height * scale));
  const hasViewBox = viewBoxSize(attributes["viewBox"]) !== null;
  const kept = Object.entries(attributes).filter(
    ([name, value]) =>
      name !== "width" && name !== "height" && name !== "viewBox" && isSafeAttribute(name, value),
  );
  const viewBox = hasViewBox
    ? (attributes["viewBox"] ?? "")
    : `0 0 ${proportions.width} ${proportions.height}`;
  return [...kept, ["viewBox", viewBox], ["width", String(width)], ["height", String(height)]];
}

export interface PreparedSvg {
  readonly bytes: Uint8Array;
  /** The shape the root declares. */
  readonly proportions: PixelSize;
}

/**
 * Reads an SVG once as markup and writes it back safe and sized. Its root must be an `svg`
 * element whose shape can be read; the root is given a large size in that shape so the app draws
 * it from as many pixels as the display needs. Everything that could run script or load anything
 * is left out: script-capable elements, event handlers, references outside the document, any
 * value naming `javascript:`, comments, declarations and processing instructions. The route also
 * serves it with a policy that forbids script, so this is the second of two locks. The work grows
 * with the file's length and nothing else.
 */
export function prepareSvg(svg: Uint8Array): PreparedSvg | null {
  const text = new TextDecoder().decode(svg);
  if (/<!ENTITY/i.test(text)) return null;
  const output: Array<string> = [];
  let proportions: PixelSize | null = null;
  let refused = false;
  let rootSeen = false;
  let openElements = 0;
  let droppedDepth = 0;
  let rootClosed = false;
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (refused || rootClosed) return;
        if (droppedDepth > 0 || SCRIPT_CAPABLE_ELEMENTS.has(localName(name))) {
          droppedDepth += 1;
          return;
        }
        if (!rootSeen) {
          rootSeen = true;
          proportions = localName(name) === "svg" ? rootProportions(attributes) : null;
          if (proportions === null) {
            refused = true;
            return;
          }
          output.push(startTag(name, sizedRootAttributes(attributes, proportions)));
          openElements = 1;
          return;
        }
        const safe = Object.entries(attributes).filter(([attribute, value]) =>
          isSafeAttribute(attribute, value),
        );
        output.push(startTag(name, safe));
        openElements += 1;
      },
      ontext(value) {
        if (refused || rootClosed || !rootSeen || droppedDepth > 0) return;
        output.push(escapeText(value));
      },
      onclosetag(name) {
        if (refused || rootClosed) return;
        if (droppedDepth > 0) {
          droppedDepth -= 1;
          return;
        }
        if (openElements === 0) return;
        output.push(`</${name}>`);
        openElements -= 1;
        if (openElements === 0) rootClosed = true;
      },
    },
    { xmlMode: true },
  );
  for (let offset = 0; offset < text.length && !refused && !rootClosed; offset += SVG_READ_STEP) {
    parser.write(text.slice(offset, offset + SVG_READ_STEP));
  }
  if (!refused && !rootClosed) parser.end();
  if (refused || proportions === null) return null;
  return { bytes: new TextEncoder().encode(output.join("")), proportions };
}
