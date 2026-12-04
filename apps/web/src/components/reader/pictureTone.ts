import { type PictureTone, couldBeClear, knownTone, toneOf } from "~/state/pictureTones";

import type { PictureOnNewGround } from "./themeAdaptation";

/** Logos and icons are small; a photograph this tall is never looked at. */
const MAX_PICTURE_HEIGHT = 200;
const MAX_PICTURES_PER_MESSAGE = 16;
/** A picture drawn this much in the tone that vanished, and little in the other, is flipped. */
const MIN_FLIPPED_SHARE = 0.3;
const MAX_OPPOSITE_SHARE = 0.25;
/** A picture with at least this much drawn in the tone that vanished keeps its backing. */
const MIN_VANISHING_SHARE = 0.15;
/** Turns dark shapes light and light ones dark, and leaves colours close to what they were. */
const FLIPPED = "invert(1) hue-rotate(180deg)";

interface Pending {
  readonly picture: PictureOnNewGround;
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
 * white one disappears on a light page. Each small picture whose new ground hides a tone is looked
 * at now, unless it was looked at before, while the message is warmed or shown earlier, and the
 * returned function decides them all when the message is about to be shown, which never waits for
 * them: a picture whose tone is not known by then keeps the colour it sat on as sent behind it for
 * this showing, and its tone, when it arrives, is only remembered for the next. Nothing about a
 * picture changes once the message is shown.
 */
export function lookAtPicturesOnNewGround(pictures: ReadonlyArray<PictureOnNewGround>): () => void {
  const pending: Array<Pending> = [];
  for (const picture of pictures) {
    if (pending.length === MAX_PICTURES_PER_MESSAGE) break;
    const { image } = picture;
    const source = image.currentSrc === "" ? image.src : image.currentSrc;
    if (!couldBeClear(source) || image.offsetHeight > MAX_PICTURE_HEIGHT) continue;
    const found = knownTone(source);
    if (found !== undefined && !found.isClear) continue;
    const entry: Pending = { picture, found };
    pending.push(entry);
    if (entry.found !== undefined) continue;
    void toneOf(source).then((tone) => {
      entry.found = tone;
    });
  }
  let isDecided = false;
  return () => {
    if (isDecided) return;
    isDecided = true;
    for (const entry of pending) decide(entry.picture, entry.found);
  };
}
