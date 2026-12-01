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
/** Turns dark shapes light and light ones dark, and leaves colours close to what they were. */
const FLIPPED = "invert(1) hue-rotate(180deg)";

interface Waiting {
  readonly picture: PictureOnNewGround;
  readonly vanishes: PictureTone;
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
 * A logo drawn in black on a clear background disappears when its white page turns dark, and a
 * white one disappears on a light page. Each small picture whose ground changed sides is decided
 * before the message is shown: flipped when it is made of the tone that vanished. A picture looked
 * at before is decided at once; one that is not known within a short wait keeps the colour it sat
 * on as sent behind it, and its tone, when it arrives, is only remembered. Nothing about a picture
 * changes once the message is shown. Resolves once every picture has been decided.
 */
export function fitPicturesToGround(
  pictures: ReadonlyArray<PictureOnNewGround>,
  stop: AbortSignal,
): Promise<void> {
  const waiting: Array<Waiting> = [];
  for (const picture of pictures.slice(0, MAX_PICTURES_PER_MESSAGE)) {
    const { image, groundIsDark } = picture;
    const source = image.currentSrc === "" ? image.src : image.currentSrc;
    if (!couldBeClear(source) || image.offsetHeight > MAX_PICTURE_HEIGHT) continue;
    const vanishes: PictureTone = groundIsDark ? "darkOnClear" : "lightOnClear";
    const known = knownTone(source);
    if (known === vanishes) flip(image);
    if (known !== undefined) continue;
    const entry: Waiting = {
      picture,
      vanishes,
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
    const decide = () => {
      if (isDecided) return;
      isDecided = true;
      clearTimeout(deadline);
      if (!stop.aborted) {
        for (const entry of waiting) {
          if (entry.found === undefined) keepBacking(entry.picture);
          if (entry.found === entry.vanishes) flip(entry.picture.image);
        }
      }
      resolve();
    };
    const deadline = setTimeout(decide, TONE_WAIT_MILLIS);
    void Promise.all(waiting.map((entry) => entry.read)).then(decide);
    stop.addEventListener("abort", decide, { once: true });
  });
}
