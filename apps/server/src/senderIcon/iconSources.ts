// @effect-diagnostics nodeBuiltinImport:off -- BIMI is a DNS TXT record and Gravatar keys on a SHA-256 hash.
import * as NodeCrypto from "node:crypto";
import * as NodeDns from "node:dns/promises";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpClientRequest } from "effect/http";

import type { PublicHttpClient } from "../net/publicHosts.ts";

import {
  MAX_PICTURE_BYTES,
  fitsDecodeLimit,
  prepareSvg,
  sniffImage,
  type IconImage,
  type PixelSize,
} from "./iconImage.ts";
import { readMarkup } from "./markup.ts";
import { lessCertain, type IconAnswer, type LookupOutcome } from "./SenderIcons.ts";

const FETCH_TIMEOUT = "4 seconds";
const DNS_TIMEOUT = "3 seconds";
const MAX_IMAGE_BYTES = MAX_PICTURE_BYTES;
const MAX_PAGE_BYTES = 768 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
/** Smaller icons look worse than the monogram the interface draws instead. */
const MIN_ICON_PIXELS = 32;
/** Enough for the largest icon on a 3x display, so looking further would not show. */
const SHARP_ICON_PIXELS = 108;
/** A page's own image is used only when it is square, as a logo is and a banner is not. */
const MAX_PAGE_IMAGE_ASPECT = 1.1;
const GRAVATAR_PIXELS = 160;
const MAX_SITE_CANDIDATES = 4;
/** Within the lookup's own limit, so the best icon found by then is kept rather than lost. */
const SITE_SEARCH_BUDGET = "9 seconds";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

interface Fetched {
  readonly bytes: Uint8Array;
  /** The final address after redirects. */
  readonly url: string;
}

const tooLarge = { _tag: "TooLarge" } as const;
const RETRY_LATER_STATUS = 429;
const FIRST_SERVER_ERROR_STATUS = 500;
/** DNS answers meaning the name certainly has nothing, rather than that no answer came. */
const DNS_NOTHING_CODES = new Set(["ENODATA", "ENOTFOUND"]);
const MAX_CAUSE_DEPTH = 8;

/**
 * What looking somewhere found, and how the place answered. Unanswered means a timeout, a failed
 * connection or a server asking to be tried later; refused means it would not talk to us. Either
 * way the place may well have something.
 */
interface Looked<A> {
  readonly value: Option.Option<A>;
  readonly outcome: LookupOutcome;
}

function answered<A>(value: Option.Option<A>): Looked<A> {
  return { value, outcome: "settled" };
}

function unanswered<A>(): Looked<A> {
  return { value: Option.none<A>(), outcome: "unanswered" };
}

function refused<A>(): Looked<A> {
  return { value: Option.none<A>(), outcome: "refused" };
}

/** The `code` of an error or of any error it was caused by, such as `ENOTFOUND`. */
function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && typeof current === "object" && current !== null;
    depth += 1
  ) {
    const code: unknown = Reflect.get(current, "code");
    if (typeof code === "string") return code;
    current = Reflect.get(current, "cause");
  }
  return null;
}

function hasTag(error: unknown, tag: string): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "_tag") === tag;
}

/**
 * Whether a failed request still told us the place has nothing: only a body over the limit. A
 * host refused as not public, or not found when connecting, is not counted, since a lookup that
 * merely failed for now looks the same.
 */
function failureMeansNothing(error: unknown): boolean {
  return error === tooLarge;
}

/** Statuses with which a server refuses to talk to us, rather than says it has nothing. */
const REFUSED_STATUSES = new Set([401, 403, 451]);

function asksToComeBack(status: number): boolean {
  return status === RETRY_LATER_STATUS || status >= FIRST_SERVER_ERROR_STATUS;
}

function concatenate(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

type RequestPurpose = "page" | "image" | "manifest";

/**
 * The headers Safari sends for each kind of request, in its order, apart from asking for the body
 * uncompressed. Some sites refuse a request that lacks them, depending on the client's TLS.
 */
const BROWSER_HEADERS: Record<RequestPurpose, ReadonlyArray<readonly [string, string]>> = {
  page: [
    ["accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"],
    ["sec-fetch-site", "none"],
    ["sec-fetch-dest", "document"],
    ["accept-language", "en-GB,en;q=0.9"],
    ["sec-fetch-mode", "navigate"],
  ],
  image: [
    [
      "accept",
      "image/webp,image/avif,image/jxl,image/heic,image/heic-sequence,video/*;q=0.8,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
    ],
    ["sec-fetch-site", "cross-site"],
    ["sec-fetch-dest", "image"],
    ["accept-language", "en-GB,en;q=0.9"],
    ["sec-fetch-mode", "no-cors"],
  ],
  manifest: [
    ["accept", "*/*"],
    ["sec-fetch-site", "same-origin"],
    ["sec-fetch-dest", "manifest"],
    ["accept-language", "en-GB,en;q=0.9"],
    ["sec-fetch-mode", "cors"],
  ],
};

function getRequest(url: string, purpose: RequestPurpose) {
  let request = HttpClientRequest.get(url);
  for (const [name, value] of BROWSER_HEADERS[purpose]) {
    request = HttpClientRequest.setHeader(request, name, value);
  }
  return request.pipe(
    HttpClientRequest.setHeader("user-agent", BROWSER_USER_AGENT),
    HttpClientRequest.setHeader("accept-encoding", "identity"),
  );
}

/**
 * A GET with a time limit and a byte limit, read as a stream so a huge body is cut off early.
 * The client refuses anything but a public HTTPS address, on every redirect too. Answered with
 * nothing when the server says so, unanswered when it could not be asked.
 */
const fetchLooked = Effect.fn("SenderIcons.fetchLooked")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
  purpose: RequestPurpose = "image",
) {
  const request = getRequest(url, purpose);
  return yield* Effect.gen(function* () {
    const response = yield* client.execute(request);
    if (asksToComeBack(response.status)) return unanswered<Fetched>();
    if (REFUSED_STATUSES.has(response.status)) return refused<Fetched>();
    if (response.status !== 200) return answered(Option.none<Fetched>());
    const declared = Number(response.headers["content-length"] ?? "0");
    if (declared > maxBytes) return answered(Option.none<Fetched>());
    let received = 0;
    const chunks = yield* response.stream.pipe(
      Stream.mapEffect((chunk) => {
        received += chunk.byteLength;
        return received > maxBytes ? Effect.fail(tooLarge) : Effect.succeed(chunk);
      }),
      Stream.runCollect,
    );
    const fetched: Fetched = { bytes: concatenate(chunks), url: response.url || url };
    return answered(Option.some(fetched));
  }).pipe(
    Effect.scoped,
    Effect.timeout(FETCH_TIMEOUT),
    Effect.catch((error) =>
      Effect.succeed(
        failureMeansNothing(error) ? answered(Option.none<Fetched>()) : unanswered<Fetched>(),
      ),
    ),
  );
});

/** A GET with a time limit and a byte limit; nothing when it did not succeed, for whatever reason. */
export const fetchLimited = Effect.fn("SenderIcons.fetchLimited")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
) {
  const looked = yield* fetchLooked(client, url, maxBytes);
  return looked.value;
});

interface FoundImage {
  readonly image: IconImage;
  /** Null for SVG, which is sharp at any size. */
  readonly size: PixelSize | null;
  /** The shape it is drawn in: its pixel size, or the proportions an SVG declares. */
  readonly proportions: PixelSize | null;
}

/** How many pixels an image can be drawn from: its smaller side, or infinity for SVG. */
function pixelsOf(found: FoundImage): number {
  if (found.size === null) return Number.POSITIVE_INFINITY;
  return Math.min(found.size.width, found.size.height);
}

/** Keeps only real images big enough to look good, with SVG made unable to run anything. */
function acceptImage(bytes: Uint8Array): Option.Option<FoundImage> {
  const sniffed = sniffImage(bytes);
  if (sniffed === null) return Option.none();
  if (sniffed.contentType === "image/svg+xml") {
    const prepared = prepareSvg(bytes);
    if (prepared === null) return Option.none();
    const image: IconImage = { bytes: prepared.bytes, contentType: sniffed.contentType };
    return Option.some({ image, size: null, proportions: prepared.proportions });
  }
  const size = sniffed.size;
  if (size === null || Math.max(size.width, size.height) < MIN_ICON_PIXELS) return Option.none();
  if (!fitsDecodeLimit(sniffed)) return Option.none();
  return Option.some({
    image: { bytes, contentType: sniffed.contentType },
    size,
    proportions: size,
  });
}

function isSquare(found: FoundImage): boolean {
  const shape = found.proportions;
  if (shape === null) return false;
  const longest = Math.max(shape.width, shape.height);
  const shortest = Math.min(shape.width, shape.height);
  return shortest > 0 && longest / shortest <= MAX_PAGE_IMAGE_ASPECT;
}

const fetchFound = Effect.fn("SenderIcons.fetchFound")(function* (
  client: PublicHttpClient,
  url: string,
) {
  const fetched = yield* fetchLooked(client, url, MAX_IMAGE_BYTES);
  const found = Option.flatMap(fetched.value, (entry) => acceptImage(entry.bytes));
  return { value: found, outcome: fetched.outcome } satisfies Looked<FoundImage>;
});

const fetchImage = Effect.fn("SenderIcons.fetchImage")(function* (
  client: PublicHttpClient,
  url: string,
) {
  const found = yield* fetchFound(client, url);
  const image = Option.map(found.value, (entry) => entry.image);
  return { value: image, outcome: found.outcome } satisfies Looked<IconImage>;
});

/** The picture the person chose on Gravatar, or nothing: `d=404` turns the default art off. */
export const gravatarIcon = Effect.fn("SenderIcons.gravatar")(function* (
  client: PublicHttpClient,
  address: string,
) {
  const hash = NodeCrypto.createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
  const looked = yield* fetchImage(
    client,
    `https://gravatar.com/avatar/${hash}?s=${GRAVATAR_PIXELS}&d=404`,
  );
  return { image: looked.value, outcome: looked.outcome } satisfies IconAnswer;
});

interface DnsFailure {
  readonly _tag: "DnsFailure";
  readonly code: string | null;
}

/** A name's TXT records; none, answered, when DNS says there are none. */
const readTxt = (name: string) =>
  Effect.tryPromise({
    try: () => NodeDns.resolveTxt(name),
    catch: (error): DnsFailure => ({ _tag: "DnsFailure", code: errorCode(error) }),
  }).pipe(
    Effect.timeout(DNS_TIMEOUT),
    Effect.map((records) => answered(Option.some(records.map((parts) => parts.join(""))))),
    Effect.catch((error) => {
      const code = hasTag(error, "DnsFailure") ? errorCode(error) : null;
      const isNothing = code !== null && DNS_NOTHING_CODES.has(code);
      return Effect.succeed(
        isNothing ? answered(Option.none<Array<string>>()) : unanswered<Array<string>>(),
      );
    }),
  );

/** The logo address from a `v=BIMI1; l=https://…` record. */
export function bimiLogoUrl(records: ReadonlyArray<string>): string | null {
  for (const record of records) {
    if (!/^\s*v\s*=\s*BIMI1\s*(;|$)/i.test(record)) continue;
    const location = /(?:^|;)\s*l\s*=\s*([^;\s]+)/i.exec(record)?.[1] ?? "";
    if (location.startsWith("https://")) return location;
  }
  return null;
}

/** The brand logo the organisation publishes for mail clients in DNS, always an SVG. */
export const bimiIcon = Effect.fn("SenderIcons.bimi")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  const records = yield* readTxt(`default._bimi.${organisation}`);
  if (records.outcome !== "settled") return unanswered<IconImage>();
  const location = bimiLogoUrl(Option.getOrElse(records.value, () => []));
  if (location === null) return answered(Option.none<IconImage>());
  const image = yield* fetchImage(client, location);
  const logo = Option.filter(image.value, (found) => found.contentType === "image/svg+xml");
  return { value: logo, outcome: image.outcome } satisfies Looked<IconImage>;
});

interface SiteCandidate {
  readonly url: string;
  /** Pixels the page declares, with SVG and touch icons ranked as large. */
  readonly score: number;
}

const SVG_SCORE = 256;
const TOUCH_ICON_SCORE = 180;
const UNSIZED_ICON_SCORE = 32;
const MAX_MANIFEST_CANDIDATES = 2;
/** Longer attribute values than this are not sizes or types anyone writes. */
const MAX_DESCRIPTOR_TEXT = 256;

function largestDeclaredSize(sizes: string | null): number | null {
  if (sizes === null || sizes.length > MAX_DESCRIPTOR_TEXT) return null;
  if (/\bany\b/i.test(sizes)) return SVG_SCORE;
  let largest = 0;
  for (const match of sizes.matchAll(/(\d+)\s*x\s*(\d+)/gi)) {
    largest = Math.max(largest, Number(match[1]), Number(match[2]));
  }
  return largest > 0 ? largest : null;
}

function resolve(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function isSvgSource(href: string, type: string | null): boolean {
  if (type?.trim().toLowerCase() === "image/svg+xml") return true;
  try {
    return new URL(href, "https://page.invalid/").pathname.toLowerCase().endsWith(".svg");
  } catch {
    return false;
  }
}

function scoreOf(
  rel: string,
  href: string,
  type: string | null,
  sizes: string | null,
): number | null {
  const tokens = rel.toLowerCase().split(/\s+/);
  const isTouchIcon =
    tokens.includes("apple-touch-icon") || tokens.includes("apple-touch-icon-precomposed");
  const isIcon = tokens.includes("icon");
  if (!isTouchIcon && !isIcon) return null;
  if (isSvgSource(href, type)) return SVG_SCORE;
  const declared = largestDeclaredSize(sizes);
  if (declared !== null) return declared;
  if (isTouchIcon) return TOUCH_ICON_SCORE;
  return UNSIZED_ICON_SCORE;
}

function rankedUrls(candidates: ReadonlyArray<SiteCandidate>, limit: number): Array<string> {
  return candidates
    .toSorted((left, right) => right.score - left.score)
    .map((entry) => entry.url)
    .slice(0, limit);
}

/** What a home page declares about itself that can stand for its sender. */
export interface SiteDeclarations {
  /** The icons it links, largest declared first. */
  readonly icons: ReadonlyArray<string>;
  /** Its web app manifest, which lists the app's own icons. */
  readonly manifest: string | null;
  /**
   * The image its schema.org markup gives for the page, often the organisation's logo, from a
   * `meta`, `link` or `img` with `itemprop="image"`.
   */
  readonly pageImage: string | null;
}

interface DeclaredIcon {
  readonly href: string;
  readonly score: number;
}

function lowerCaseNames(attributes: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  const lowered = new Map<string, string>();
  for (const [name, value] of attributes) {
    const key = name.toLowerCase();
    if (!lowered.has(key)) lowered.set(key, value);
  }
  return lowered;
}

function isItemImage(attributes: ReadonlyMap<string, string>): boolean {
  const itemprop = attributes.get("itemprop")?.toLowerCase().split(/\s+/) ?? [];
  return itemprop.includes("image");
}

/**
 * What a home page declares, read once with a tokenizer: its icon links, its manifest link, its
 * `base` address and the first `itemprop="image"` on a `meta`, `link` or `img`, wherever each
 * falls. Comments, scripts, styles and attribute values are never mistaken for elements.
 */
export function siteDeclarations(html: string, pageUrl: string): SiteDeclarations {
  const icons: Array<DeclaredIcon> = [];
  let manifest: string | null = null;
  let pageImage: string | null = null;
  let baseHref: string | null = null;
  const notePageImage = (attributes: ReadonlyMap<string, string>, address: string | undefined) => {
    if (pageImage !== null || address === undefined || address.trim() === "") return;
    if (isItemImage(attributes)) pageImage = address.trim();
  };
  const noteLink = (attributes: ReadonlyMap<string, string>) => {
    notePageImage(attributes, attributes.get("href"));
    const rel = attributes.get("rel");
    const href = attributes.get("href")?.trim();
    if (rel === undefined || href === undefined || href === "") return;
    if (manifest === null && rel.toLowerCase().split(/\s+/).includes("manifest")) {
      manifest = href;
      return;
    }
    const score = scoreOf(
      rel,
      href,
      attributes.get("type") ?? null,
      attributes.get("sizes") ?? null,
    );
    if (score !== null && score >= MIN_ICON_PIXELS) icons.push({ href, score });
  };
  readMarkup(
    html,
    {
      startTag(tag) {
        if (tag.inForeignContent) return;
        const attributes = lowerCaseNames(tag.attributes);
        switch (tag.name.toLowerCase()) {
          case "base":
            if (baseHref === null) baseHref = attributes.get("href")?.trim() ?? null;
            return;
          case "link":
            noteLink(attributes);
            return;
          case "meta":
            notePageImage(attributes, attributes.get("content"));
            return;
          case "img":
            notePageImage(attributes, attributes.get("src"));
            return;
        }
      },
    },
    { xml: false },
  );
  const base = (baseHref === null ? null : resolve(baseHref, pageUrl)) ?? pageUrl;
  const resolvedIcons: Array<SiteCandidate> = [];
  for (const icon of icons) {
    const url = resolve(icon.href, base);
    if (url !== null) resolvedIcons.push({ url, score: icon.score });
  }
  return {
    icons: [...new Set(rankedUrls(resolvedIcons, MAX_SITE_CANDIDATES))],
    manifest: manifest === null ? null : resolve(manifest, base),
    pageImage: pageImage === null ? null : resolve(pageImage, base),
  };
}

function textField(entry: object, name: string): string | null {
  const value: unknown = Reflect.get(entry, name);
  return typeof value === "string" ? value : null;
}

/** The largest icons a web app manifest lists. */
export function manifestIcons(text: string, manifestUrl: string): ReadonlyArray<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const icons: unknown = Reflect.get(parsed, "icons");
  if (!Array.isArray(icons)) return [];
  const declared: Array<SiteCandidate> = [];
  for (const entry of icons) {
    if (typeof entry !== "object" || entry === null) continue;
    const source = textField(entry, "src");
    const url = source === null ? null : resolve(source.trim(), manifestUrl);
    if (source === null || url === null) continue;
    const isSvg = isSvgSource(source, textField(entry, "type"));
    const score = isSvg
      ? SVG_SCORE
      : (largestDeclaredSize(textField(entry, "sizes")) ?? UNSIZED_ICON_SCORE);
    if (score < MIN_ICON_PIXELS) continue;
    declared.push({ url, score });
  }
  return rankedUrls(declared, MAX_MANIFEST_CANDIDATES);
}

interface HomePage {
  readonly declarations: SiteDeclarations;
  /** The final address after redirects. */
  readonly url: string;
}

type PageOutcome = "unanswered" | "refused" | "nothing" | "partial" | "whole";

/** A page missing for certain or read whole is settled; one cut short did not answer in full. */
function lookupOutcomeOf(page: PageOutcome): LookupOutcome {
  switch (page) {
    case "nothing":
    case "whole":
      return "settled";
    case "refused":
      return "refused";
    case "unanswered":
    case "partial":
      return "unanswered";
  }
}

/** A home page, if one was read, and whether it was read in full or found to be missing. */
interface PageRead {
  readonly page: Option.Option<HomePage>;
  readonly outcome: LookupOutcome;
}

/**
 * A page's declarations from what arrived within the time limit, up to `maxBytes`, characters
 * split across pieces decoded whole. A page cut short by the time limit or a failure still gives
 * everything declared in what did arrive, but does not count as answered.
 */
const readPage = Effect.fn("SenderIcons.readPage")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
) {
  const request = getRequest(url, "page");
  const decoder = new TextDecoder();
  const pieces: Array<string> = [];
  const state: { url: string | null; outcome: PageOutcome } = { url: null, outcome: "unanswered" };
  let received = 0;
  const isEnough = (chunk: Uint8Array) => {
    const allowed = chunk.subarray(0, Math.max(0, maxBytes - received));
    received += allowed.byteLength;
    pieces.push(decoder.decode(allowed, { stream: true }));
    return received >= maxBytes;
  };
  yield* Effect.gen(function* () {
    const response = yield* client.execute(request);
    if (asksToComeBack(response.status)) return;
    if (REFUSED_STATUSES.has(response.status)) {
      state.outcome = "refused";
      return;
    }
    if (response.status !== 200) {
      state.outcome = "nothing";
      return;
    }
    state.url = response.url || url;
    state.outcome = "partial";
    yield* response.stream.pipe(Stream.takeUntil(isEnough), Stream.runDrain);
    state.outcome = "whole";
  }).pipe(
    Effect.scoped,
    Effect.timeout(FETCH_TIMEOUT),
    Effect.catch((error) => {
      if (state.url === null && failureMeansNothing(error)) state.outcome = "nothing";
      return Effect.void;
    }),
  );
  if (state.url === null) {
    return { page: Option.none(), outcome: lookupOutcomeOf(state.outcome) } satisfies PageRead;
  }
  pieces.push(decoder.decode());
  const page: HomePage = {
    declarations: siteDeclarations(pieces.join(""), state.url),
    url: state.url,
  };
  return { page: Option.some(page), outcome: lookupOutcomeOf(state.outcome) } satisfies PageRead;
});

/** The organisation's home page, or its www one when that is missing or does not answer. */
const homePage = Effect.fn("SenderIcons.homePage")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  let outcome: LookupOutcome = "settled";
  for (const url of [`https://${organisation}/`, `https://www.${organisation}/`]) {
    const read = yield* readPage(client, url, MAX_PAGE_BYTES);
    outcome = lessCertain(outcome, read.outcome);
    if (Option.isSome(read.page)) return { page: read.page, outcome } satisfies PageRead;
  }
  return { page: Option.none(), outcome } satisfies PageRead;
});

/** The sharpest of the images found: SVG first, then the one with the most pixels. */
function sharpest(found: ReadonlyArray<Option.Option<FoundImage>>): Option.Option<FoundImage> {
  let best = Option.none<FoundImage>();
  for (const entry of found) {
    if (Option.isNone(entry)) continue;
    if (Option.isNone(best) || pixelsOf(entry.value) > pixelsOf(best.value)) best = entry;
  }
  return best;
}

function isSharp(found: Option.Option<FoundImage>): boolean {
  return Option.isSome(found) && pixelsOf(found.value) >= SHARP_ICON_PIXELS;
}

/**
 * The sharpest image one search has found so far, kept when the search runs out of time, and
 * whether every place it looked answered.
 */
class SearchProgress {
  best = Option.none<FoundImage>();
  outcome: LookupOutcome = "settled";

  /** Keeps the image if it is the sharpest yet, and says whether that is sharp enough to stop. */
  consider(found: Looked<FoundImage>): boolean {
    this.note(found.outcome);
    this.best = sharpest([this.best, found.value]);
    return isSharp(this.best);
  }

  note(outcome: LookupOutcome) {
    this.outcome = lessCertain(this.outcome, outcome);
  }

  /** Settled when a sharp picture was found, otherwise as the least certain source answered. */
  answer(): IconAnswer {
    return {
      image: Option.map(this.best, (found) => found.image),
      outcome: isSharp(this.best) ? "settled" : this.outcome,
    };
  }
}

/** Tries the addresses in order, one at a time, and says whether a sharp image turned up. */
const tryEach = Effect.fn("SenderIcons.tryEach")(function* (
  client: PublicHttpClient,
  urls: ReadonlyArray<string>,
  progress: SearchProgress,
) {
  for (const url of urls) {
    if (progress.consider(yield* fetchFound(client, url))) return true;
  }
  return false;
});

const tryManifest = Effect.fn("SenderIcons.tryManifest")(function* (
  client: PublicHttpClient,
  manifestUrl: string | null,
  progress: SearchProgress,
) {
  if (manifestUrl === null) return false;
  const manifest = yield* fetchLooked(client, manifestUrl, MAX_MANIFEST_BYTES, "manifest");
  progress.note(manifest.outcome);
  if (Option.isNone(manifest.value)) return false;
  const text = new TextDecoder().decode(manifest.value.value.bytes);
  return yield* tryEach(client, manifestIcons(text, manifest.value.value.url), progress);
});

const tryPageImage = Effect.fn("SenderIcons.tryPageImage")(function* (
  client: PublicHttpClient,
  pageImage: string | null,
  progress: SearchProgress,
) {
  if (pageImage === null) return false;
  const found = yield* fetchFound(client, pageImage);
  return progress.consider({
    value: Option.filter(found.value, isSquare),
    outcome: found.outcome,
  });
});

const searchWebsite = Effect.fn("SenderIcons.searchWebsite")(function* (
  client: PublicHttpClient,
  organisation: string,
  progress: SearchProgress,
) {
  const home = yield* homePage(client, organisation);
  progress.note(home.outcome);
  const pageUrl = Option.match(home.page, {
    onNone: () => `https://${organisation}/`,
    onSome: (found) => found.url,
  });
  const declarations = Option.match(home.page, {
    onNone: () => siteDeclarations("", pageUrl),
    onSome: (found) => found.declarations,
  });
  if (yield* tryEach(client, declarations.icons, progress)) return;
  if (yield* tryManifest(client, declarations.manifest, progress)) return;
  const origin = new URL(pageUrl).origin;
  const fallbacks = [`${origin}/apple-touch-icon.png`, `${origin}/favicon.ico`].filter(
    (url) => !declarations.icons.includes(url),
  );
  if (yield* tryEach(client, fallbacks, progress)) return;
  yield* tryPageImage(client, declarations.pageImage, progress);
});

/**
 * The website's sharpest icon: the icons its home page links, then those its manifest lists, then
 * the usual fixed addresses and the page's own square image, stopping at the first sharp one.
 * When the search runs out of time, the sharpest image found by then is the answer, unsettled
 * unless it is sharp.
 */
export const websiteIcon = Effect.fn("SenderIcons.website")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  const progress = new SearchProgress();
  const finished = yield* searchWebsite(client, organisation, progress).pipe(
    Effect.timeoutOption(SITE_SEARCH_BUDGET),
  );
  if (Option.isNone(finished)) progress.note("unanswered");
  return progress.answer();
});
