interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** How long a message waits for the sizes of its pictures before it is shown without them. */
const SIZE_WAIT_MILLIS = 250;
const SIZE_POLL_MILLIS = 20;
const SIZE_GIVE_UP_MILLIS = 10_000;
const MAX_PICTURES_PER_MESSAGE = 24;
const IMAGE_TAG = /<img\b[^>]*>/gi;

const sizes = new Map<string, PictureSize>();
/** Pictures already asked about, whatever came of it, so one without a size is not waited for twice. */
const answered = new Set<string>();
const asking = new Map<string, Promise<void>>();

function attributeOf(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
  return match === null ? null : (match[1] ?? "").replace(/&amp;/g, "&");
}

/** The pictures a message does not give both a width and a height for, by their address. */
function picturesWithoutSize(html: string): ReadonlyArray<string> {
  const sources = new Set<string>();
  for (const [tag] of html.matchAll(IMAGE_TAG)) {
    const source = attributeOf(tag, "src");
    const isSized = attributeOf(tag, "width") !== null && attributeOf(tag, "height") !== null;
    if (source !== null && source !== "" && !isSized) sources.add(source);
  }
  return [...sources].slice(0, MAX_PICTURES_PER_MESSAGE);
}

function remember(source: string, width: number, height: number) {
  if (width > 0 && height > 0) sizes.set(source, { width, height });
}

/**
 * Asks for a picture and notes its size as soon as the browser knows it, which is when the first
 * of its bytes arrive and long before it has loaded.
 */
function askSize(source: string): Promise<void> {
  const started = asking.get(source);
  if (started !== undefined) return started;
  const asked = new Promise<void>((resolve) => {
    const picture = new Image();
    const startedAt = Date.now();
    const finish = () => {
      clearInterval(poll);
      remember(source, picture.naturalWidth, picture.naturalHeight);
      answered.add(source);
      asking.delete(source);
      resolve();
    };
    const poll = setInterval(() => {
      const gaveUp = Date.now() - startedAt > SIZE_GIVE_UP_MILLIS;
      if (picture.naturalWidth > 0 || gaveUp) finish();
    }, SIZE_POLL_MILLIS);
    picture.addEventListener("load", finish);
    picture.addEventListener("error", finish);
    picture.src = source;
  });
  asking.set(source, asked);
  return asked;
}

/**
 * Finds out how large a message's pictures are before it is shown, so the space for each can be
 * kept and nothing moves as they load. Resolves once every size is known, or after a short wait
 * for a slow picture, whichever is first. A message whose sizes are known resolves at once.
 */
export function sizePictures(html: string | null): Promise<void> {
  if (html === null) return Promise.resolve();
  const unknown = picturesWithoutSize(html).filter((source) => !answered.has(source));
  if (unknown.length === 0) return Promise.resolve();
  const allSized = Promise.all(unknown.map(askSize));
  const waitedEnough = new Promise<void>((resolve) => setTimeout(resolve, SIZE_WAIT_MILLIS));
  return Promise.race([allSized, waitedEnough]).then(() => undefined);
}

function reserve(picture: HTMLImageElement, size: PictureSize) {
  const givesWidth = picture.hasAttribute("width") || picture.style.width !== "";
  if (!givesWidth) picture.setAttribute("width", String(size.width));
  picture.style.aspectRatio = `${size.width} / ${size.height}`;
}

/**
 * Keeps the space for each picture in a message whose size is known, in the frame it was just
 * written into, and notes the size of every other picture when it loads, for next time.
 */
export function reservePictureSpace(document: Document): void {
  for (const picture of document.images) {
    const source = picture.getAttribute("src") ?? "";
    const size = sizes.get(source);
    const isSized = picture.hasAttribute("width") && picture.hasAttribute("height");
    if (size !== undefined && !isSized) reserve(picture, size);
  }
  document.addEventListener(
    "load",
    (event) => {
      const target = event.target;
      if (target === null || !("naturalWidth" in target)) return;
      const picture = target as HTMLImageElement;
      remember(picture.getAttribute("src") ?? "", picture.naturalWidth, picture.naturalHeight);
    },
    true,
  );
}
