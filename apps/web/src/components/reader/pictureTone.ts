import { type PictureTone, couldBeClear, knownTone, toneOf } from "~/state/pictureTones";

import type { PictureOnNewGround } from "./themeAdaptation";

/** Logos and icons are small; a photograph this tall is never looked at. */
const MAX_PICTURE_HEIGHT = 200;
const MAX_PICTURES_PER_MESSAGE = 16;
/**
 * How long a message waits for the tone of a picture not looked at before, alongside its wait for
 * pictures' sizes. A picture still unknown then keeps the colour it sat on as sent.
 */
const TONE_WAIT_MILLIS = 120;
/** A picture drawn this much in the tone that vanished, and little in the other, is flipped. */
const MIN_FLIPPED_SHARE = 0.3;
const MAX_OPPOSITE_SHARE = 0.25;
/** A picture with at least this much drawn in the tone that vanished keeps its backing. */
const MIN_VANISHING_SHARE = 0.15;
/** Turns dark shapes light and light ones dark, and leaves colours close to what they were. */
const FLIPPED = "invert(1) hue-rotate(180deg)";

interface Waiting {
  readonly picture: PictureOnNewGround;
  readonly read: Promise<void>;
  found: PictureTone | undefined;
}

function flip(image: HTMLImageElement) {
  image.style.setProperty("filter", FLIPPED, "important");
}

function keepBacking(picture: PictureOnNewGround) {
  picture.image.style.setProperty("background-color", picture.backing, "important");
}

/**
 * Decides one picture for its new ground. A picture with nothing clear in it carries its own
 * ground and is left alone. One drawn mostly in the tone that vanished there is flipped; one with a
 * real part in that tone among others, such as dark lettering beside a coloured mark, keeps the
 * colour it sat on as sent behind it, as does one whose tone is not known. Anything else, such as a
 * colourful illustration, is left as it is.
 */
function decide(picture: PictureOnNewGround, tone: PictureTone | undefined) {
  if (tone === undefined) {
    keepBacking(picture);
    return;
  }
  if (!tone.isClear) return;
  const vanishing = picture.groundIsDark ? tone.darkShare : tone.lightShare;
  const staying = picture.groundIsDark ? tone.lightShare : tone.darkShare;
  if (vanishing >= MIN_FLIPPED_SHARE && staying < MAX_OPPOSITE_SHARE) {
    flip(picture.image);
    return;
  }
  if (vanishing >= MIN_VANISHING_SHARE) keepBacking(picture);
}

/**
 * A logo drawn in black on a clear background disappears when its white page turns dark, and a
 * white one disappears on a light page. Each small picture whose ground changed sides is decided
 * before the message is shown. A picture looked at before is decided at once; one that is not
 * known within a short wait keeps the colour it sat on as sent behind it, and its tone, when it
 * arrives, is only remembered. Nothing about a picture changes once the message is shown.
 * Resolves once every picture has been decided.
 */
export function fitPicturesToGround(
  pictures: ReadonlyArray<PictureOnNewGround>,
  stop: AbortSignal,
): Promise<void> {
  const waiting: Array<Waiting> = [];
  for (const picture of pictures.slice(0, MAX_PICTURES_PER_MESSAGE)) {
    const { image } = picture;
    const source = image.currentSrc === "" ? image.src : image.currentSrc;
    if (!couldBeClear(source) || image.offsetHeight > MAX_PICTURE_HEIGHT) continue;
    const known = knownTone(source);
    if (known !== undefined) {
      decide(picture, known);
      continue;
    }
    const entry: Waiting = {
      picture,
      read: toneOf(source).then((tone) => {
        entry.found = tone;
      }),
      found: undefined,
    };
    waiting.push(entry);
  }
  if (waiting.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let isDecided = false;
    const decideAll = () => {
      if (isDecided) return;
      isDecided = true;
      clearTimeout(deadline);
      if (!stop.aborted) {
        for (const entry of waiting) decide(entry.picture, entry.found);
      }
      resolve();
    };
    const deadline = setTimeout(decideAll, TONE_WAIT_MILLIS);
    void Promise.all(waiting.map((entry) => entry.read)).then(decideAll);
    stop.addEventListener("abort", decideAll, { once: true });
  });
}
