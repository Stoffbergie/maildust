import { MESSAGE_PICTURE_PATH, MESSAGE_PICTURE_URL_PARAM } from "@mailbridge/contracts";

import { resolveServerUrl } from "~/rpc/connection";

import type { PictureOnNewGround } from "./themeAdaptation";

/** What a picture is made of: dark or light shapes on a clear background, or anything else. */
type PictureTone = "darkOnClear" | "lightOnClear" | "other";

const SAMPLE_PIXELS = 48;
/** Logos and icons are small; a photograph this tall is never looked at. */
const MAX_PICTURE_HEIGHT = 200;
const MAX_PICTURES_PER_MESSAGE = 16;
/** A picture sent inside the message is looked at directly when it is small enough to be a logo. */
const MAX_INLINE_LENGTH = 400_000;
const CLEAR_ALPHA = 40;
const SOLID_ALPHA = 128;
const MIN_CLEAR_SHARE = 0.12;
const MIN_TONE_SHARE = 0.3;
const MAX_OPPOSITE_SHARE = 0.25;
/** Turns dark shapes light and light ones dark, and leaves colours close to what they were. */
const FLIPPED = "invert(1) hue-rotate(180deg)";

const MAX_TONES = 2_000;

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
  if (solid === 0 || clear / total < MIN_CLEAR_SHARE) return "other";
  const darkShare = dark / solid;
  const lightShare = light / solid;
  if (darkShare >= MIN_TONE_SHARE && lightShare < MAX_OPPOSITE_SHARE) return "darkOnClear";
  if (lightShare >= MIN_TONE_SHARE && darkShare < MAX_OPPOSITE_SHARE) return "lightOnClear";
  return "other";
}

/** Where the app can read a picture's pixels: itself when it came with the message, else the local server. */
function readableAddress(source: string): string | null {
  if (source.startsWith("data:")) return source;
  return resolveServerUrl(MESSAGE_PICTURE_PATH, { [MESSAGE_PICTURE_URL_PARAM]: source });
}

async function readTone(source: string): Promise<PictureTone> {
  const address = readableAddress(source);
  if (address === null) return "other";
  const picture = new Image();
  picture.crossOrigin = "anonymous";
  picture.decoding = "async";
  picture.src = address;
  try {
    await picture.decode();
  } catch {
    return "other";
  }
  const longest = Math.max(picture.naturalWidth, picture.naturalHeight, 1);
  const scale = Math.min(1, SAMPLE_PIXELS / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) return "other";
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return toneOfPixels(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

function rememberTone(source: string, tone: PictureTone) {
  tones.set(source, tone);
  const oldest = tones.keys().next();
  if (tones.size > MAX_TONES && oldest.done !== true) tones.delete(oldest.value);
}

function toneOf(source: string): Promise<PictureTone> {
  const started = reading.get(source);
  if (started !== undefined) return started;
  const tone = readTone(source).then((found) => {
    if (!source.startsWith("data:")) rememberTone(source, found);
    reading.delete(source);
    return found;
  });
  reading.set(source, tone);
  return tone;
}

function couldBeClear(source: string): boolean {
  if (source.startsWith("data:")) {
    return /^data:image\/(png|gif|webp)/i.test(source) && source.length <= MAX_INLINE_LENGTH;
  }
  return /^https:\/\//i.test(source) && !/\.jpe?g(?:$|[?#])/i.test(source);
}

/**
 * A logo drawn in black on a clear background disappears when its white page turns dark, and a
 * white one disappears on a light page. Each small picture whose ground changed sides is looked
 * at once, through the local server, and flipped when it is made of the tone that vanished. A
 * picture already looked at is flipped at once. Resolves once every picture has been decided.
 */
export function fitPicturesToGround(pictures: ReadonlyArray<PictureOnNewGround>): Promise<void> {
  const decisions: Array<Promise<void>> = [];
  for (const { image, groundIsDark } of pictures.slice(0, MAX_PICTURES_PER_MESSAGE)) {
    const source = image.currentSrc === "" ? image.src : image.currentSrc;
    if (!couldBeClear(source) || image.offsetHeight > MAX_PICTURE_HEIGHT) continue;
    const vanishes: PictureTone = groundIsDark ? "darkOnClear" : "lightOnClear";
    const flipIfNeeded = (tone: PictureTone) => {
      if (tone === vanishes) image.style.setProperty("filter", FLIPPED, "important");
    };
    const known = tones.get(source);
    if (known === undefined) decisions.push(toneOf(source).then(flipIfNeeded));
    else flipIfNeeded(known);
  }
  return Promise.all(decisions).then(() => undefined);
}
