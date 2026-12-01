import {
  MAX_PICTURE_BYTES,
  fitsDecodeLimit,
  readPictureHeader,
} from "@mailbridge/shared/pictureHeader";

interface Colour {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * How a sender's picture becomes a round icon, read once from its pixels. Positions and sizes are
 * in the picture's own pixels.
 *
 * - `photo`: fills the circle edge to edge, like a person's photo.
 * - `square`: a logo on a solid square or rounded tile, drawn on a plate of that colour with the
 *   logo kept whole.
 * - `disc`: artwork that is already round or fills the circle, drawn just past the circle's edge
 *   so the circle never shows the artwork's own soft rim.
 * - `logo`: a shape on a clear background, set in the middle of a plate with room around it.
 */
export type PictureLayout =
  | { readonly kind: "photo" }
  | {
      readonly kind: "square";
      readonly plate: string;
      readonly box: Box;
      readonly foreground: Box | null;
      readonly region: Box;
    }
  | {
      readonly kind: "disc";
      readonly centreX: number;
      readonly centreY: number;
      readonly radius: number;
      readonly plate: string;
      readonly rimColour: string;
      readonly region: Box;
    }
  | { readonly kind: "logo"; readonly plate: string; readonly content: Box; readonly region: Box };

const SAMPLE_PIXELS = 96;
const SEEN_ALPHA = 16;
const SOLID_ALPHA = 240;
const RIM_SAMPLES = 72;
const RIM_INSET = 0.94;
/** Round artwork may be cut at its rim, as where a mark's legs meet its circle. */
const MIN_SOLID_RIM_SHARE = 0.75;
/** Only artwork about as tall as it is wide can fill a circle. */
const MAX_ROUND_ASPECT = 1.2;
/** A mark beside the artwork, like a trademark sign, is left out of its bounds when this small. */
const MAX_STRAY_SHARE = 0.03;
const STRAY_SEARCH_SHARE = 0.2;
/** A direction whose solid edge is this far inside the rest is a cut-out, not the rim. */
const CUT_OUT_SHARE = 0.85;
const RIM_COLOUR_DISTANCE = 40;
const UNIFORM_RIM_SHARE = 0.8;
/** A rim reaching further than this past its nearest point is a rounded tile, not a circle. */
const MAX_ROUND_REACH = 1.1;
const RIM_DIRECTIONS = 32;
const SAME_COLOUR_DISTANCE = 28;
const UNIFORM_BORDER_SHARE = 0.9;
const FOREGROUND_DISTANCE = 48;
const LIGHT_LUMINANCE = 0.7;
const MIN_LIGHT_SHARE = 0.6;
const LIGHT_PLATE = "#ffffff";
const DARK_PLATE = "#17181a";
/** A logo's corners stay this far inside the circle, as a share of its radius. */
const LOGO_REACH = 0.8;
/** A logo is never wider or taller than this share of the circle. */
const LOGO_SPAN = 0.7;
/** A square's logo may come this close to the circle before it is drawn smaller. */
const SQUARE_REACH = 0.92;
/** Round artwork is drawn this many device pixels past the circle. */
const RIM_OVERSCAN_PIXELS = 1;
/** A bitmap is enlarged at most this much; more would blur it. */
const MAX_ENLARGEMENT = 1.25;
/** Artwork drawn smaller than this share of the circle cannot be made out. */
const MIN_ARTWORK_SHARE = 0.4;

function distance(left: Colour, right: Colour): number {
  return Math.hypot(left.red - right.red, left.green - right.green, left.blue - right.blue);
}

function channelLight(channel: number): number {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function luminance(colour: Colour): number {
  return (
    0.2126 * channelLight(colour.red) +
    0.7152 * channelLight(colour.green) +
    0.0722 * channelLight(colour.blue)
  );
}

function cssColour(colour: Colour): string {
  return `rgb(${Math.round(colour.red)} ${Math.round(colour.green)} ${Math.round(colour.blue)})`;
}

/** The colour most of the others are close to, so a few stray samples do not shift it. */
function dominant(colours: ReadonlyArray<Colour>): Colour {
  let best = colours[0] ?? { red: 0, green: 0, blue: 0 };
  let bestNeighbours = -1;
  for (const candidate of colours) {
    const neighbours = colours.filter(
      (colour) => distance(colour, candidate) <= SAME_COLOUR_DISTANCE,
    ).length;
    if (neighbours > bestNeighbours) {
      best = candidate;
      bestNeighbours = neighbours;
    }
  }
  return best;
}

class Sample {
  readonly width: number;
  readonly height: number;
  /** Picture pixels per sample pixel. */
  readonly scale: number;
  private readonly pixels: Uint8ClampedArray;

  constructor(width: number, height: number, scale: number, pixels: Uint8ClampedArray) {
    this.width = width;
    this.height = height;
    this.scale = scale;
    this.pixels = pixels;
  }

  private offset(x: number, y: number): number {
    const column = Math.min(this.width - 1, Math.max(0, Math.floor(x)));
    const row = Math.min(this.height - 1, Math.max(0, Math.floor(y)));
    return (row * this.width + column) * 4;
  }

  /** Clear outside the picture. */
  alpha(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.pixels[this.offset(x, y) + 3] ?? 0;
  }

  colour(x: number, y: number): Colour {
    const offset = this.offset(x, y);
    return {
      red: this.pixels[offset] ?? 0,
      green: this.pixels[offset + 1] ?? 0,
      blue: this.pixels[offset + 2] ?? 0,
    };
  }

  /** The part of the picture to draw for a box: one sample pixel more, to keep its soft edge. */
  regionOf(box: Box): Box {
    return this.toPicture({
      left: Math.max(0, box.left - 1),
      top: Math.max(0, box.top - 1),
      right: Math.min(this.width, box.right + 1),
      bottom: Math.min(this.height, box.bottom + 1),
    });
  }

  toPicture(box: Box): Box {
    return {
      left: box.left * this.scale,
      top: box.top * this.scale,
      right: box.right * this.scale,
      bottom: box.bottom * this.scale,
    };
  }
}

function readSample(image: HTMLImageElement): Sample | null {
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  if (longest === 0) return null;
  const shrink = Math.min(1, SAMPLE_PIXELS / longest);
  const width = Math.max(1, Math.round(image.naturalWidth * shrink));
  const height = Math.max(1, Math.round(image.naturalHeight * shrink));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  return new Sample(width, height, image.naturalWidth / width, pixels);
}

function boundsWhere(sample: Sample, area: Box, includes: (x: number, y: number) => boolean) {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (let y = area.top; y < area.bottom; y += 1) {
    for (let x = area.left; x < area.right; x += 1) {
      if (!includes(x, y)) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right < left) return null;
  return { left, top, right, bottom };
}

function seenCount(sample: Sample, area: Box): number {
  let count = 0;
  for (let y = area.top; y < area.bottom; y += 1) {
    for (let x = area.left; x < area.right; x += 1) {
      if (sample.alpha(x, y) > SEEN_ALPHA) count += 1;
    }
  }
  return count;
}

type Side = "left" | "right" | "top" | "bottom";

const SIDES: ReadonlyArray<Side> = ["left", "right", "top", "bottom"];

/** One line of the box `step` lines in from a side, what lies beyond it, and what is left. */
function cutAt(box: Box, side: Side, step: number) {
  switch (side) {
    case "left": {
      const at = box.left + step - 1;
      return {
        line: { ...box, left: at, right: at + 1 },
        outside: { ...box, right: at },
        inside: { ...box, left: at + 1 },
      };
    }
    case "right": {
      const at = box.right - step;
      return {
        line: { ...box, left: at, right: at + 1 },
        outside: { ...box, left: at + 1 },
        inside: { ...box, right: at },
      };
    }
    case "top": {
      const at = box.top + step - 1;
      return {
        line: { ...box, top: at, bottom: at + 1 },
        outside: { ...box, bottom: at },
        inside: { ...box, top: at + 1 },
      };
    }
    case "bottom": {
      const at = box.bottom - step;
      return {
        line: { ...box, top: at, bottom: at + 1 },
        outside: { ...box, top: at + 1 },
        inside: { ...box, bottom: at },
      };
    }
  }
}

function trimSide(sample: Sample, box: Box, side: Side, total: number): Box {
  const isColumn = side === "left" || side === "right";
  const extent = isColumn ? box.right - box.left : box.bottom - box.top;
  for (let step = 1; step < extent * STRAY_SEARCH_SHARE; step += 1) {
    const { line, outside, inside } = cutAt(box, side, step);
    if (seenCount(sample, line) > 0) continue;
    const isStray = seenCount(sample, outside) / total <= MAX_STRAY_SHARE;
    return isStray ? inside : box;
  }
  return box;
}

/**
 * The artwork's bounds without a small mark standing apart at a side, such as a trademark sign:
 * a side moves in past the first empty line near it when little lies beyond.
 */
function withoutStrayMarks(sample: Sample, box: Box): Box {
  const total = Math.max(1, seenCount(sample, box));
  let trimmed = box;
  for (const side of SIDES) trimmed = trimSide(sample, trimmed, side, total);
  return trimmed;
}

function solidRimShare(sample: Sample, box: Box): number {
  const centreX = (box.left + box.right) / 2;
  const centreY = (box.top + box.bottom) / 2;
  const radius = (Math.min(box.right - box.left, box.bottom - box.top) / 2) * RIM_INSET;
  let solid = 0;
  for (let index = 0; index < RIM_SAMPLES; index += 1) {
    const angle = (index / RIM_SAMPLES) * Math.PI * 2;
    const x = centreX + Math.cos(angle) * radius;
    const y = centreY + Math.sin(angle) * radius;
    if (sample.alpha(x, y) >= SOLID_ALPHA) solid += 1;
  }
  return solid / RIM_SAMPLES;
}

function cornersAreSolid(sample: Sample, box: Box): boolean {
  const corners: ReadonlyArray<readonly [number, number]> = [
    [box.left, box.top],
    [box.right - 1, box.top],
    [box.left, box.bottom - 1],
    [box.right - 1, box.bottom - 1],
  ];
  return corners.every(([x, y]) => sample.alpha(x, y) >= SOLID_ALPHA);
}

function borderColours(sample: Sample, box: Box): Array<Colour> {
  const colours: Array<Colour> = [];
  for (let x = box.left; x < box.right; x += 1) {
    colours.push(sample.colour(x, box.top), sample.colour(x, box.bottom - 1));
  }
  for (let y = box.top; y < box.bottom; y += 1) {
    colours.push(sample.colour(box.left, y), sample.colour(box.right - 1, y));
  }
  return colours;
}

function squareLayout(sample: Sample, box: Box): PictureLayout {
  const border = borderColours(sample, box);
  const background = dominant(border);
  const matching = border.filter((colour) => distance(colour, background) <= SAME_COLOUR_DISTANCE);
  if (matching.length / border.length < UNIFORM_BORDER_SHARE) return { kind: "photo" };
  return squareOf(sample, box, background);
}

function squareOf(sample: Sample, box: Box, background: Colour): PictureLayout {
  const foreground = boundsWhere(
    sample,
    box,
    (x, y) =>
      sample.alpha(x, y) >= SOLID_ALPHA &&
      distance(sample.colour(x, y), background) > FOREGROUND_DISTANCE,
  );
  return {
    kind: "square",
    plate: cssColour(background),
    box: sample.toPicture(box),
    foreground: foreground === null ? null : sample.toPicture(foreground),
    region: sample.regionOf(box),
  };
}

/**
 * Artwork that fills the circle with a rim of one colour: round, or a rounded tile, which is drawn
 * as a square so what is on it stays whole. Null when the rim changes colour, as a ring of colours
 * does.
 */
function discLayout(sample: Sample, box: Box): PictureLayout | null {
  const centreX = (box.left + box.right) / 2;
  const centreY = (box.top + box.bottom) / 2;
  const reach = Math.hypot(box.right - box.left, box.bottom - box.top) / 2;
  const edges: Array<number> = [];
  for (let index = 0; index < RIM_DIRECTIONS; index += 1) {
    const angle = (index / RIM_DIRECTIONS) * Math.PI * 2;
    let solidFrom = 0;
    for (let distanceOut = reach; distanceOut > 0; distanceOut -= 0.5) {
      const x = centreX + Math.cos(angle) * distanceOut;
      const y = centreY + Math.sin(angle) * distanceOut;
      if (sample.alpha(x, y) >= SOLID_ALPHA) {
        solidFrom = distanceOut;
        break;
      }
    }
    edges.push(solidFrom);
  }
  const median = edges.toSorted((left, right) => left - right)[Math.floor(edges.length / 2)] ?? 0;
  const rimEdges = edges.filter((edge) => edge >= CUT_OUT_SHARE * median);
  const radius = Math.min(...rimEdges);
  const inside = Math.max(0, radius - 1);
  const rim: Array<Colour> = [];
  for (let index = 0; index < RIM_SAMPLES; index += 1) {
    const angle = (index / RIM_SAMPLES) * Math.PI * 2;
    const x = centreX + Math.cos(angle) * inside;
    const y = centreY + Math.sin(angle) * inside;
    if (sample.alpha(x, y) >= SOLID_ALPHA) rim.push(sample.colour(x, y));
  }
  const rimColour = dominant(rim);
  const matching = rim.filter((colour) => distance(colour, rimColour) <= RIM_COLOUR_DISTANCE);
  if (matching.length / Math.max(1, rim.length) < UNIFORM_RIM_SHARE) return null;
  if (Math.max(...rimEdges) / radius > MAX_ROUND_REACH) return squareOf(sample, box, rimColour);
  return {
    kind: "disc",
    centreX: centreX * sample.scale,
    centreY: centreY * sample.scale,
    radius: Math.max(1, radius - 1) * sample.scale,
    plate: luminance(rimColour) < 0.5 ? LIGHT_PLATE : DARK_PLATE,
    rimColour: cssColour(rimColour),
    region: sample.regionOf(box),
  };
}

function logoLayout(sample: Sample, box: Box): PictureLayout {
  let solid = 0;
  let light = 0;
  for (let y = box.top; y < box.bottom; y += 1) {
    for (let x = box.left; x < box.right; x += 1) {
      if (sample.alpha(x, y) < SOLID_ALPHA) continue;
      solid += 1;
      if (luminance(sample.colour(x, y)) > LIGHT_LUMINANCE) light += 1;
    }
  }
  const isLight = solid > 0 && light / solid >= MIN_LIGHT_SHARE;
  return {
    kind: "logo",
    plate: isLight ? DARK_PLATE : LIGHT_PLATE,
    content: sample.toPicture(box),
    region: sample.regionOf(box),
  };
}

function asDataUrl(bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      resolve(typeof reader.result === "string" ? reader.result : null);
    });
    reader.addEventListener("error", () => resolve(null));
    reader.readAsDataURL(new Blob([bytes], { type: contentType }));
  });
}

/** The response's bytes, read piece by piece and given up the moment they pass the limit. */
const TRY_LATER_STATUS = 503;

/** A sender's picture, no picture, or no answer yet, in which case it is worth asking again later. */
export type SenderPictureLoad =
  | { readonly kind: "picture"; readonly image: HTMLImageElement }
  | { readonly kind: "none" }
  | { readonly kind: "later" };

type FetchedBytes =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly kind: "none" }
  | { readonly kind: "later" };

const NO_PICTURE = { kind: "none" } as const;
const ASK_LATER = { kind: "later" } as const;

function joined(pieces: ReadonlyArray<Uint8Array>, length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.byteLength;
  }
  return bytes;
}

/**
 * The response's bytes, read piece by piece and given up the moment they pass the limit. When
 * the service cannot be reached or asks to be tried later, the answer is to ask again later.
 */
async function fetchBytes(source: string): Promise<FetchedBytes> {
  let response: Response;
  try {
    response = await fetch(source);
  } catch {
    return ASK_LATER;
  }
  if (response.status === TRY_LATER_STATUS) return ASK_LATER;
  if (response.status !== 200 || response.body === null) return NO_PICTURE;
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_PICTURE_BYTES) {
    await response.body.cancel();
    return NO_PICTURE;
  }
  const reader = response.body.getReader();
  const pieces: Array<Uint8Array> = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_PICTURE_BYTES) {
        await reader.cancel();
        return NO_PICTURE;
      }
      pieces.push(value);
    }
  } catch {
    return ASK_LATER;
  }
  return { kind: "bytes", bytes: joined(pieces, received) };
}

/**
 * Loads a sender's picture and decodes it: none when there is none or it declares a size past
 * the limit, later when the service has no answer yet. The sizes are read from the file's own
 * bytes before any image is made from them, every picture of an icon file included, so a small
 * file claiming a vast size is never handed to the browser to decode.
 */
export async function loadSenderPicture(source: string): Promise<SenderPictureLoad> {
  const fetched = await fetchBytes(source);
  if (fetched.kind !== "bytes") return fetched;
  const declared = readPictureHeader(fetched.bytes);
  if (declared === null || !fitsDecodeLimit(declared)) return NO_PICTURE;
  const address = await asDataUrl(fetched.bytes, declared.contentType);
  if (address === null) return NO_PICTURE;
  const image = new Image();
  image.decoding = "async";
  image.src = address;
  try {
    await image.decode();
    return { kind: "picture", image };
  } catch {
    return NO_PICTURE;
  }
}

/** Reads how a picture should sit in a circle, or null when it has nothing to show. */
export function layoutPicture(image: HTMLImageElement): PictureLayout | null {
  const sample = readSample(image);
  if (sample === null) return null;
  const whole: Box = { left: 0, top: 0, right: sample.width, bottom: sample.height };
  const bounds = boundsWhere(sample, whole, (x, y) => sample.alpha(x, y) > SEEN_ALPHA);
  if (bounds === null) return null;
  const seen = withoutStrayMarks(sample, bounds);
  if (cornersAreSolid(sample, seen)) return squareLayout(sample, seen);
  const width = seen.right - seen.left;
  const height = seen.bottom - seen.top;
  const isRoundish = Math.max(width, height) / Math.min(width, height) <= MAX_ROUND_ASPECT;
  const disc =
    isRoundish && solidRimShare(sample, seen) >= MIN_SOLID_RIM_SHARE
      ? discLayout(sample, seen)
      : null;
  return disc ?? logoLayout(sample, seen);
}

interface Placement {
  /** Device pixels per picture pixel. */
  readonly scale: number;
  /** The picture point drawn at the circle's centre. */
  readonly centreX: number;
  readonly centreY: number;
  readonly plate: string;
  /** How much of the picture shows: its drawn size in device pixels. */
  readonly artworkPixels: number;
  /** The part of the picture drawn, leaving out stray marks beside the artwork. */
  readonly region: Box;
}

function fitLogo(content: Box, region: Box, pixels: number, plate: string): Placement {
  const width = content.right - content.left;
  const height = content.bottom - content.top;
  const bySpan = (LOGO_SPAN * pixels) / Math.max(width, height);
  const byReach = (LOGO_REACH * pixels) / Math.hypot(width, height);
  const scale = Math.min(bySpan, byReach);
  return {
    scale,
    centreX: (content.left + content.right) / 2,
    centreY: (content.top + content.bottom) / 2,
    plate,
    artworkPixels: Math.max(width, height) * scale,
    region,
  };
}

function farthestCorner(box: Box, centreX: number, centreY: number): number {
  const across = Math.max(Math.abs(box.left - centreX), Math.abs(box.right - centreX));
  const down = Math.max(Math.abs(box.top - centreY), Math.abs(box.bottom - centreY));
  return Math.hypot(across, down);
}

/** The square fills the circle when its logo fits inside; otherwise the logo is fitted alone. */
function placeSquare(
  layout: Extract<PictureLayout, { kind: "square" }>,
  pixels: number,
): Placement {
  const box = layout.box;
  const cover = pixels / Math.min(box.right - box.left, box.bottom - box.top);
  const centreX = (box.left + box.right) / 2;
  const centreY = (box.top + box.bottom) / 2;
  const filled = {
    scale: cover,
    centreX,
    centreY,
    plate: layout.plate,
    artworkPixels: pixels,
    region: layout.region,
  };
  const foreground = layout.foreground;
  if (foreground === null) return filled;
  const fits = farthestCorner(foreground, centreX, centreY) * cover <= (SQUARE_REACH * pixels) / 2;
  if (fits) return filled;
  return fitLogo(foreground, layout.region, pixels, layout.plate);
}

function place(image: HTMLImageElement, layout: PictureLayout, pixels: number): Placement {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const cover = pixels / Math.min(width, height);
  switch (layout.kind) {
    case "photo":
      return {
        scale: cover,
        centreX: width / 2,
        centreY: height / 2,
        plate: LIGHT_PLATE,
        artworkPixels: pixels,
        region: { left: 0, top: 0, right: width, bottom: height },
      };
    case "square":
      return placeSquare(layout, pixels);
    case "disc":
      return {
        scale: (pixels / 2 + RIM_OVERSCAN_PIXELS) / layout.radius,
        centreX: layout.centreX,
        centreY: layout.centreY,
        plate: layout.plate,
        artworkPixels: pixels,
        region: layout.region,
      };
    case "logo":
      return fitLogo(layout.content, layout.region, pixels, layout.plate);
  }
}

/** Keeps a picture from being enlarged into a blur: drawn smaller instead, or not at all. */
function sharpPlacement(
  placement: Placement,
  layout: PictureLayout,
  pixels: number,
): Placement | null {
  if (placement.scale <= MAX_ENLARGEMENT) return placement;
  if (layout.kind === "photo") return null;
  const shrink = MAX_ENLARGEMENT / placement.scale;
  const artworkPixels = placement.artworkPixels * shrink;
  if (artworkPixels < MIN_ARTWORK_SHARE * pixels) return null;
  const plate = layout.kind === "disc" ? layout.rimColour : placement.plate;
  return { ...placement, scale: MAX_ENLARGEMENT, plate, artworkPixels };
}

/**
 * Whether the picture has enough pixels to look sharp drawn `pixels` device pixels across. Asked
 * at the largest size, so a sender shows the same at every size.
 */
export function isSharpEnough(image: HTMLImageElement, layout: PictureLayout, pixels: number) {
  return sharpPlacement(place(image, layout, pixels), layout, pixels) !== null;
}

/**
 * The sender's icon drawn as a circle `pixels` device pixels across, as an image address, or null
 * when the picture has too few pixels to look sharp. Everything is drawn into one image and cut
 * round once, so nothing behind the picture can show at its edge.
 */
export function drawSenderIcon(
  image: HTMLImageElement,
  layout: PictureLayout,
  pixels: number,
): string | null {
  const placement = sharpPlacement(place(image, layout, pixels), layout, pixels);
  if (placement === null) return null;
  const canvas = document.createElement("canvas");
  canvas.width = pixels;
  canvas.height = pixels;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.fillStyle = placement.plate;
  context.fillRect(0, 0, pixels, pixels);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const region = placement.region;
  const regionWidth = region.right - region.left;
  const regionHeight = region.bottom - region.top;
  const left = pixels / 2 + (region.left - placement.centreX) * placement.scale;
  const top = pixels / 2 + (region.top - placement.centreY) * placement.scale;
  context.drawImage(
    image,
    region.left,
    region.top,
    regionWidth,
    regionHeight,
    left,
    top,
    regionWidth * placement.scale,
    regionHeight * placement.scale,
  );
  context.globalCompositeOperation = "destination-in";
  context.beginPath();
  context.arc(pixels / 2, pixels / 2, pixels / 2, 0, Math.PI * 2);
  context.fill();
  return canvas.toDataURL("image/png");
}
