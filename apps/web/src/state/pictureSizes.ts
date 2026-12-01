interface PictureSize {
  readonly width: number;
  readonly height: number;
}

interface Picture {
  /** What the picture is remembered under: its address, or a short fingerprint of an inline one. */
  readonly key: string;
  readonly source: string;
}

interface Flight {
  readonly landed: Promise<void>;
  readonly startedAt: number;
}

/**
 * A message is not held back for its pictures' sizes: the ones found ahead keep their space, and
 * the frame waits briefly for any it still lacks.
 */
const SIZE_WAIT_MILLIS = 0;
const SIZE_POLL_MILLIS = 20;
const SIZE_GIVE_UP_MILLIS = 10_000;
const MAX_PICTURES_PER_MESSAGE = 24;
const MAX_REMEMBERED = 4_000;
const FINGERPRINT_EDGE = 80;
/** How far a picture's real shape may differ from its remembered one before it is fitted. */
const HINT_TOLERANCE = 0.02;
/** Sizes of pictures on the web are kept across restarts, so a message opened tomorrow has them. */
const STORAGE_KEY = "mailbridge:picture-sizes";
const SAVE_DELAY_MILLIS = 2_000;

const sizes = new Map<string, PictureSize>();
/** Pictures already asked about, whatever came of it, so one without a size is not waited for twice. */
const answered = new Set<string>();
const flights = new Map<string, Flight>();

/** A picture sent inside the message is megabytes of text, so it is known by its length and ends. */
function keyOf(source: string): string {
  if (!source.startsWith("data:")) return source;
  return `${source.length}:${source.slice(0, FINGERPRINT_EDGE)}:${source.slice(-FINGERPRINT_EDGE)}`;
}

function forgetOldest(remembered: Map<string, unknown> | Set<string>) {
  const oldest = remembered.keys().next();
  if (remembered.size > MAX_REMEMBERED && oldest.done !== true) remembered.delete(oldest.value);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const kept: Array<readonly [string, number, number]> = [];
    for (const [key, size] of sizes) {
      if (/^https?:/i.test(key)) kept.push([key, size.width, size.height]);
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(kept.slice(-MAX_REMEMBERED)));
    } catch {}
  }, SAVE_DELAY_MILLIS);
}

function loadRemembered() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === null) return;
    const entries = JSON.parse(saved) as ReadonlyArray<readonly [string, number, number]>;
    for (const [key, width, height] of entries.slice(-MAX_REMEMBERED)) {
      if (typeof key !== "string" || !(width > 0) || !(height > 0)) continue;
      sizes.set(key, { width, height });
      answered.add(key);
    }
  } catch {}
}

loadRemembered();

function remember(key: string, width: number, height: number) {
  answered.add(key);
  forgetOldest(answered);
  if (width <= 0 || height <= 0) return;
  const known = sizes.get(key);
  if (known?.width === width && known.height === height) return;
  sizes.set(key, { width, height });
  forgetOldest(sizes);
  saveSoon();
}

/** The pictures a parsed message does not give both a width and a height for. */
function picturesWithoutSize(parsed: Document): ReadonlyArray<Picture> {
  const found = new Map<string, Picture>();
  for (const image of parsed.images) {
    const source = image.getAttribute("src") ?? "";
    const isSized = image.hasAttribute("width") && image.hasAttribute("height");
    if (source !== "" && !isSized) found.set(keyOf(source), { key: keyOf(source), source });
  }
  return [...found.values()].slice(0, MAX_PICTURES_PER_MESSAGE);
}

/**
 * Asks for a picture and notes its size as soon as the browser knows it, which is when the first
 * of its bytes arrive and long before it has loaded.
 */
function ask(picture: Picture): Flight {
  const inFlight = flights.get(picture.key);
  if (inFlight !== undefined) return inFlight;
  const startedAt = Date.now();
  const landed = new Promise<void>((resolve) => {
    const image = new Image();
    const finish = () => {
      clearInterval(poll);
      image.removeEventListener("load", finish);
      image.removeEventListener("error", finish);
      remember(picture.key, image.naturalWidth, image.naturalHeight);
      flights.delete(picture.key);
      resolve();
    };
    const poll = setInterval(() => {
      if (image.naturalWidth > 0) {
        finish();
        return;
      }
      if (Date.now() - startedAt <= SIZE_GIVE_UP_MILLIS) return;
      image.src = "";
      finish();
    }, SIZE_POLL_MILLIS);
    image.addEventListener("load", finish);
    image.addEventListener("error", finish);
    image.src = picture.source;
  });
  const flight = { landed, startedAt };
  flights.set(picture.key, flight);
  return flight;
}

/**
 * Finds out how large a message's pictures are before it is shown, so the space for each can be
 * kept and nothing moves as they load. Resolves once every size is known, or once the slowest
 * picture has had its short wait, counted from when it was first asked for. A message whose sizes
 * are known resolves at once.
 */
export function sizePictures(parsed: Document): Promise<void> {
  const unknown = picturesWithoutSize(parsed).filter((picture) => !answered.has(picture.key));
  if (unknown.length === 0) return Promise.resolve();
  const asked = unknown.map(ask);
  const lastStart = Math.max(...asked.map((flight) => flight.startedAt));
  const stillToWait = Math.max(0, lastStart + SIZE_WAIT_MILLIS - Date.now());
  const allSized = Promise.all(asked.map((flight) => flight.landed));
  const waitedEnough = new Promise<void>((resolve) => setTimeout(resolve, stillToWait));
  return Promise.race([allSized, waitedEnough]).then(() => undefined);
}

/**
 * Keeps a picture's space with its ratio. A width or a styled height the sender gave is left as
 * it is and the ratio fills in the other side. A picture with neither gets its own width, so it
 * is laid out at full size from the start; that includes one with only a `height` attribute,
 * which the frame's `height: auto` overrides, so it has always been drawn at its own size.
 */
function reserve(image: HTMLImageElement, size: PictureSize) {
  const senderSized =
    image.hasAttribute("width") || image.style.width !== "" || image.style.height !== "";
  if (!senderSized) image.setAttribute("width", String(size.width));
  image.style.aspectRatio = `${size.width} / ${size.height}`;
  image.dataset.sizeHint = `${size.width}x${size.height}`;
}

/**
 * A remembered size is a hint: a picture that turns out to have another shape keeps the space
 * its hint gave it, so the page does not move, and is drawn whole inside it.
 */
function correctHint(image: HTMLImageElement) {
  const hint = image.dataset.sizeHint;
  if (hint === undefined || image.naturalWidth === 0 || image.naturalHeight === 0) return;
  const [width = 0, height = 0] = hint.split("x").map(Number);
  const hintedRatio = width / height;
  const realRatio = image.naturalWidth / image.naturalHeight;
  if (Math.abs(hintedRatio - realRatio) / realRatio > HINT_TOLERANCE) {
    image.style.setProperty("object-fit", "contain", "important");
  }
}

/**
 * A picture the sender gave a width and a height in pixels is drawn in that shape, the way mail
 * clients draw it, rather than taking its own shape once it loads and moving the page by a pixel
 * or more.
 */
function keepSendersShape(image: HTMLImageElement) {
  const width = image.getAttribute("width") ?? "";
  const height = image.getAttribute("height") ?? "";
  const inPixels = /^\d+$/.test(width) && /^\d+$/.test(height) && Number(height) > 0;
  if (inPixels && image.style.aspectRatio === "") image.style.aspectRatio = `${width} / ${height}`;
}

/**
 * Keeps the space for each picture in a message whose size is known, in the frame it was just
 * written into, and notes the size of every other picture when it loads, for next time.
 */
export function reservePictureSpace(document: Document): void {
  for (const image of document.images) {
    const size = sizes.get(keyOf(image.getAttribute("src") ?? ""));
    const isSized = image.hasAttribute("width") && image.hasAttribute("height");
    if (size !== undefined && !isSized) reserve(image, size);
    if (isSized) keepSendersShape(image);
    if (image.complete && image.naturalWidth > 0) correctHint(image);
  }
  document.addEventListener(
    "load",
    (event) => {
      const target = event.target;
      if (target === null || !("naturalWidth" in target)) return;
      const image = target as HTMLImageElement;
      const source = image.getAttribute("src") ?? "";
      correctHint(image);
      if (source !== "") remember(keyOf(source), image.naturalWidth, image.naturalHeight);
    },
    true,
  );
}
