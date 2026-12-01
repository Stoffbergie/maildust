import {
  MAX_PICTURE_BYTES,
  fitsDecodeLimit,
  readPictureHeader,
  type DeclaredPicture,
  type PictureType,
  type PixelSize,
} from "@mailbridge/shared/pictureHeader";

import { readMarkup, type StartTag } from "./markup.ts";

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
const PICTURE_ELEMENTS = new Set(["image", "feimage"]);
const CSS_SPACE = new Set([" ", "\t", "\n", "\r", "\f", "'", '"']);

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
function rootProportions(attributes: ReadonlyMap<string, string>): PixelSize | null {
  const viewBox = viewBoxSize(attributes.get("viewBox"));
  if (viewBox !== null) return viewBox;
  const width = lengthInPixels(attributes.get("width"));
  const height = lengthInPixels(attributes.get("height"));
  return width === null || height === null ? null : { width, height };
}

/**
 * Whether text reaches outside the SVG: a `url()` to anything but a fragment of this file, an
 * embedded data address, or a backslash, which only a CSS escape spelling one of those would
 * need. In a style sheet an import or an image set counts too.
 */
function reachesOutside(text: string, isStyleSheet: boolean): boolean {
  const lowered = text.toLowerCase();
  if (lowered.includes("\\") || lowered.includes("data:")) return true;
  if (isStyleSheet && (lowered.includes("@import") || lowered.includes("image-set"))) return true;
  let found = lowered.indexOf("url(");
  while (found !== -1) {
    let position = found + 4;
    while (position < lowered.length && CSS_SPACE.has(lowered[position] ?? "")) position += 1;
    if (lowered[position] !== "#") return true;
    found = lowered.indexOf("url(", position);
  }
  return false;
}

type AttributeVerdict = "keep" | "drop" | "refuse";

/**
 * Event handlers and script addresses are dropped. A reference outside the file refuses the whole
 * SVG, judged without regard to namespace prefixes: an `href` that is not a fragment of this file,
 * or a value that reaches outside. The app draws an SVG only as an image, where nothing outside
 * loads, so such an SVG would be drawn incomplete; refusing it lets the site's next source win.
 */
function attributeVerdict(name: string, value: string): AttributeVerdict {
  const local = localName(name);
  if (local.startsWith("on")) return "drop";
  if (reachesOutside(value, local === "style")) return "refuse";
  if (local === "href") return value.trim().startsWith("#") ? "keep" : "refuse";
  if (/javascript:/i.test(value)) return "drop";
  return "keep";
}

const NONE_KEPT: ReadonlyArray<readonly [string, string]> = [];

function keptAttributes(tag: StartTag): ReadonlyArray<readonly [string, string]> | null {
  if (tag.attributes.size === 0) return NONE_KEPT;
  const kept: Array<readonly [string, string]> = [];
  for (const [name, value] of tag.attributes) {
    const verdict = attributeVerdict(name, value);
    if (verdict === "refuse") return null;
    if (verdict === "keep") kept.push([name, value]);
  }
  return kept;
}

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function startTag(name: string, attributes: ReadonlyArray<readonly [string, string]>): string {
  if (attributes.length === 0) return `<${name}>`;
  const written = attributes.map(
    ([attribute, value]) => ` ${attribute}="${escapeAttribute(value)}"`,
  );
  return `<${name}${written.join("")}>`;
}

/** The root's kept attributes with a large size in its own proportions, and a viewBox to keep them. */
function sizedRootAttributes(
  kept: ReadonlyArray<readonly [string, string]>,
  viewBox: string | undefined,
  proportions: PixelSize,
): Array<readonly [string, string]> {
  const scale = SVG_INTRINSIC_PIXELS / Math.max(proportions.width, proportions.height);
  const width = Math.max(1, Math.round(proportions.width * scale));
  const height = Math.max(1, Math.round(proportions.height * scale));
  const ownViewBox = viewBoxSize(viewBox) === null ? undefined : viewBox;
  const writtenViewBox = ownViewBox ?? `0 0 ${proportions.width} ${proportions.height}`;
  const others = kept.filter(
    ([name]) => name !== "width" && name !== "height" && name !== "viewBox",
  );
  return [
    ...others,
    ["viewBox", writtenViewBox],
    ["width", String(width)],
    ["height", String(height)],
  ];
}

export interface PreparedSvg {
  readonly bytes: Uint8Array;
  /** The shape the root declares. */
  readonly proportions: PixelSize;
}

/**
 * Reads an SVG once as markup, with a tokenizer and no element tree, and writes it back safe and
 * sized. The document's first element must be an `svg` root whose shape can be read, checked
 * before anything is left out; it is given a large size in that shape so the app draws it from as
 * many pixels as the display needs. Script-capable elements, event handlers, script addresses,
 * comments, declarations and processing instructions are left out. An SVG that could not be drawn
 * whole as an image is refused, so the site's next source is used: one that brings in a picture or
 * refers to anything outside itself, or that would be served larger than the byte limit. The
 * route also serves it with a policy that forbids script, so this is the second of two locks. The
 * work grows with the file's length and nothing else. `maxBytes` caps the file before and after;
 * a sender icon keeps the picture limit.
 */
export function prepareSvg(svg: Uint8Array, maxBytes = MAX_PICTURE_BYTES): PreparedSvg | null {
  if (svg.byteLength > maxBytes) return null;
  const text = new TextDecoder().decode(svg);
  if (/<!ENTITY/i.test(text)) return null;
  const output: Array<string> = [];
  const openElements: Array<string> = [];
  let proportions: PixelSize | null = null;
  let refused = false;
  let rootSeen = false;
  let rootClosed = false;
  let droppedDepth = 0;
  const closeInnermost = () => {
    const name = openElements.pop();
    if (name === undefined) return;
    output.push(`</${name}>`);
    if (openElements.length === 0) rootClosed = true;
  };
  const openRoot = (tag: StartTag) => {
    rootSeen = true;
    proportions = localName(tag.name) === "svg" ? rootProportions(tag.attributes) : null;
    const kept = keptAttributes(tag);
    if (proportions === null || kept === null) {
      refused = true;
      return;
    }
    output.push(
      startTag(tag.name, sizedRootAttributes(kept, tag.attributes.get("viewBox"), proportions)),
    );
    openElements.push(tag.name);
    if (tag.selfClosing) closeInnermost();
  };
  const openChild = (tag: StartTag) => {
    const name = localName(tag.name);
    if (droppedDepth > 0 || SCRIPT_CAPABLE_ELEMENTS.has(name)) {
      if (!tag.selfClosing) droppedDepth += 1;
      return;
    }
    const kept = keptAttributes(tag);
    if (PICTURE_ELEMENTS.has(name) || kept === null) {
      refused = true;
      return;
    }
    output.push(startTag(tag.name, kept));
    openElements.push(tag.name);
    if (tag.selfClosing) closeInnermost();
  };
  readMarkup(
    text,
    {
      startTag(tag) {
        if (refused || rootClosed) return;
        if (rootSeen) openChild(tag);
        else openRoot(tag);
      },
      endTag() {
        if (refused || rootClosed) return;
        if (droppedDepth > 0) droppedDepth -= 1;
        else closeInnermost();
      },
      text(value) {
        if (refused || rootClosed || !rootSeen || droppedDepth > 0) return;
        const isStyleSheet = localName(openElements.at(-1) ?? "") === "style";
        if (isStyleSheet && reachesOutside(value, true)) {
          refused = true;
          return;
        }
        output.push(escapeText(value));
      },
    },
    { xml: true },
  );
  if (refused || proportions === null) return null;
  while (openElements.length > 0) closeInnermost();
  const bytes = new TextEncoder().encode(output.join(""));
  if (bytes.byteLength > maxBytes) return null;
  return { bytes, proportions };
}

/**
 * A picture read back from storage or the Contacts database, checked again before it is served:
 * it must be within the byte limit, a bitmap must still be small enough to decode, and an SVG is
 * prepared afresh. Null when it is no longer acceptable.
 */
export function checkedImage(bytes: Uint8Array): IconImage | null {
  if (bytes.byteLength > MAX_PICTURE_BYTES) return null;
  const sniffed = sniffImage(bytes);
  if (sniffed === null) return null;
  if (sniffed.contentType === "image/svg+xml") {
    const prepared = prepareSvg(bytes);
    return prepared === null ? null : { bytes: prepared.bytes, contentType: sniffed.contentType };
  }
  if (!fitsDecodeLimit(sniffed)) return null;
  return { bytes, contentType: sniffed.contentType };
}

export { MAX_PICTURE_BYTES, fitsDecodeLimit };
