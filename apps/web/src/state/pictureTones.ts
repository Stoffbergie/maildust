import { MESSAGE_PICTURE_PATH, MESSAGE_PICTURE_URL_PARAM } from "@mailbridge/contracts";

import { resolveServerUrl } from "~/rpc/connection";

/** What a picture is made of: how much of what it draws is dark and how much light. */
export interface PictureTone {
  /** True when enough of it is clear for whatever is behind it to show through. */
  readonly isClear: boolean;
  /** The share of its drawn pixels that are dark, and that are light. */
  readonly darkShare: number;
  readonly lightShare: number;
}

const UNREAD: PictureTone = { isClear: false, darkShare: 0, lightShare: 0 };

const SAMPLE_PIXELS = 48;
/** A picture sent inside the message is looked at directly when it is small enough to be a logo. */
const MAX_INLINE_LENGTH = 400_000;
const CLEAR_ALPHA = 40;
const SOLID_ALPHA = 128;
const MIN_CLEAR_SHARE = 0.12;
const MAX_TONES = 2_000;
/** A picture the sender drew taller than this is not a logo, and is not looked at ahead. */
const MAX_LOGO_HEIGHT = 200;
const MAX_LEARNED_PER_MESSAGE = 16;

const tones = new Map<string, PictureTone>();
const reading = new Map<string, Promise<PictureTone>>();

function channelLight(channel: number): number {
  const unit = channel / 255;
  return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function toneOfPixels(pixels: Uint8ClampedArray): PictureTone {
  let clear = 0;
  let solid = 0;
  let dark = 0;
  let light = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const alpha = pixels[offset + 3] ?? 0;
    if (alpha < CLEAR_ALPHA) clear += 1;
    if (alpha < SOLID_ALPHA) continue;
    solid += 1;
    const luminance =
      0.2126 * channelLight(pixels[offset] ?? 0) +
      0.7152 * channelLight(pixels[offset + 1] ?? 0) +
      0.0722 * channelLight(pixels[offset + 2] ?? 0);
    if (luminance < 0.2) dark += 1;
    if (luminance > 0.8) light += 1;
  }
  const total = pixels.length / 4;
  if (solid === 0) return UNREAD;
  return {
    isClear: clear / total >= MIN_CLEAR_SHARE,
    darkShare: dark / solid,
    lightShare: light / solid,
  };
}

/** Where the app can read a picture's pixels: itself when it came with the message, else the local server. */
function readableAddress(source: string): string | null {
  if (source.startsWith("data:")) return source;
  return resolveServerUrl(MESSAGE_PICTURE_PATH, { [MESSAGE_PICTURE_URL_PARAM]: source });
}

async function readTone(source: string): Promise<PictureTone> {
  const address = readableAddress(source);
  if (address === null) return UNREAD;
  const picture = new Image();
  picture.crossOrigin = "anonymous";
  picture.decoding = "async";
  picture.src = address;
  try {
    await picture.decode();
  } catch {
    return UNREAD;
  }
  const longest = Math.max(picture.naturalWidth, picture.naturalHeight, 1);
  const scale = Math.min(1, SAMPLE_PIXELS / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return UNREAD;
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return toneOfPixels(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

function rememberTone(source: string, tone: PictureTone) {
  tones.set(source, tone);
  const oldest = tones.keys().next();
  if (tones.size > MAX_TONES && oldest.done !== true) tones.delete(oldest.value);
}

/** The tone of a picture already looked at, or undefined. */
export function knownTone(source: string): PictureTone | undefined {
  return tones.get(source);
}

/** Looks at a picture once, through the local server, and remembers its tone. */
export function toneOf(source: string): Promise<PictureTone> {
  const known = tones.get(source);
  if (known !== undefined) return Promise.resolve(known);
  const started = reading.get(source);
  if (started !== undefined) return started;
  const tone = readTone(source).then((found) => {
    rememberTone(source, found);
    reading.delete(source);
    return found;
  });
  reading.set(source, tone);
  return tone;
}

/** Whether a picture's format can have a clear background: a PNG, GIF or WebP, not a JPEG. */
export function couldBeClear(source: string): boolean {
  if (source.startsWith("data:")) {
    return /^data:image\/(png|gif|webp)/i.test(source) && source.length <= MAX_INLINE_LENGTH;
  }
  return /^https:\/\//i.test(source) && !/\.jpe?g(?:$|[?#])/i.test(source);
}

/**
 * Looks ahead at the pictures of a message that could be logos, so that when it is shown in the
 * theme a logo that would vanish on its new ground is turned before the message appears. Nothing
 * waits for it.
 */
export function learnPictureTones(parsed: Document) {
  const sources = new Set<string>();
  for (const image of parsed.images) {
    const source = image.getAttribute("src") ?? "";
    const height = Number(image.getAttribute("height") ?? "0");
    const isTall = height > MAX_LOGO_HEIGHT;
    if (source === "" || isTall || !couldBeClear(source)) continue;
    sources.add(source);
    if (sources.size >= MAX_LEARNED_PER_MESSAGE) break;
  }
  for (const source of sources) void toneOf(source);
}
