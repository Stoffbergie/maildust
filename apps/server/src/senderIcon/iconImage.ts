import {
  fitsDecodeLimit,
  readPictureHeader,
  type DeclaredPicture,
  type PictureType,
  type PixelSize,
} from "@mailbridge/shared/pictureHeader";
import { Parser } from "htmlparser2";

export type IconContentType = PictureType;
export type SniffedImage = DeclaredPicture;
export type { PixelSize };

export interface IconImage {
  readonly bytes: Uint8Array;
  readonly contentType: IconContentType;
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

/** The image type from its first bytes, never from what the server claimed, and its sizes. */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  return readPictureHeader(bytes);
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

/**
 * A picture read back from storage or the Contacts database, checked again before it is served:
 * a bitmap must still be small enough to decode and an SVG is prepared afresh. Null when it is
 * no longer acceptable.
 */
export function checkedImage(bytes: Uint8Array): IconImage | null {
  const sniffed = sniffImage(bytes);
  if (sniffed === null) return null;
  if (sniffed.contentType === "image/svg+xml") {
    const prepared = prepareSvg(bytes);
    return prepared === null ? null : { bytes: prepared.bytes, contentType: sniffed.contentType };
  }
  if (!fitsDecodeLimit(sniffed)) return null;
  return { bytes, contentType: sniffed.contentType };
}

export { fitsDecodeLimit };
