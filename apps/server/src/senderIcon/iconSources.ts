// @effect-diagnostics nodeBuiltinImport:off -- BIMI is a DNS TXT record and Gravatar keys on a SHA-256 hash.
import * as NodeCrypto from "node:crypto";
import * as NodeDns from "node:dns/promises";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpClientRequest } from "effect/http";

import type { PublicHttpClient } from "../net/publicHosts.ts";

import {
  fitsDecodeLimit,
  sanitiseSvg,
  sniffImage,
  svgProportions,
  withIntrinsicSize,
  type IconImage,
  type PixelSize,
} from "./iconImage.ts";

const FETCH_TIMEOUT = "4 seconds";
const DNS_TIMEOUT = "3 seconds";
const MAX_IMAGE_BYTES = 512 * 1024;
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
const HEAD_END = /<\/head\s*>/i;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

interface Fetched {
  readonly bytes: Uint8Array;
  /** The final address after redirects. */
  readonly url: string;
}

const tooLarge = { _tag: "TooLarge" } as const;
const noRecords = { _tag: "NoRecords" } as const;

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

function getRequest(url: string) {
  return HttpClientRequest.get(url).pipe(
    HttpClientRequest.setHeader("user-agent", BROWSER_USER_AGENT),
    HttpClientRequest.setHeader("accept", "image/*,text/html;q=0.9,*/*;q=0.5"),
    HttpClientRequest.setHeader("accept-encoding", "identity"),
  );
}

/**
 * A GET with a time limit and a byte limit, read as a stream so a huge body is cut off early.
 * The client refuses anything but a public HTTPS address, on every redirect too.
 */
export const fetchLimited = Effect.fn("SenderIcons.fetchLimited")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
) {
  const request = getRequest(url);
  return yield* Effect.gen(function* () {
    const response = yield* client.execute(request);
    if (response.status !== 200) return Option.none<Fetched>();
    const declared = Number(response.headers["content-length"] ?? "0");
    if (declared > maxBytes) return Option.none<Fetched>();
    let received = 0;
    const chunks = yield* response.stream.pipe(
      Stream.mapEffect((chunk) => {
        received += chunk.byteLength;
        return received > maxBytes ? Effect.fail(tooLarge) : Effect.succeed(chunk);
      }),
      Stream.runCollect,
    );
    return Option.some<Fetched>({ bytes: concatenate(chunks), url: response.url || url });
  }).pipe(
    Effect.scoped,
    Effect.timeout(FETCH_TIMEOUT),
    Effect.orElseSucceed(() => Option.none<Fetched>()),
  );
});

/**
 * The start of a page, read until its head has ended or `maxBytes` have arrived, whichever comes
 * first. Icons are declared in the head, so a page larger than the limit still yields them.
 */
const fetchPageHead = Effect.fn("SenderIcons.fetchPageHead")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
) {
  const request = getRequest(url);
  return yield* Effect.gen(function* () {
    const response = yield* client.execute(request);
    if (response.status !== 200) return Option.none<Fetched>();
    const decoder = new TextDecoder();
    let received = 0;
    let recentText = "";
    const isEnough = (chunk: Uint8Array) => {
      received += chunk.byteLength;
      const text = recentText + decoder.decode(chunk, { stream: true });
      recentText = text.slice(-16);
      return received >= maxBytes || HEAD_END.test(text);
    };
    const chunks = yield* response.stream.pipe(Stream.takeUntil(isEnough), Stream.runCollect);
    const bytes = concatenate(chunks).subarray(0, maxBytes);
    return Option.some<Fetched>({ bytes, url: response.url || url });
  }).pipe(
    Effect.scoped,
    Effect.timeout(FETCH_TIMEOUT),
    Effect.orElseSucceed(() => Option.none<Fetched>()),
  );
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
    const safe = sanitiseSvg(bytes);
    const sized = safe === null ? null : withIntrinsicSize(safe);
    if (safe === null || sized === null) return Option.none();
    const image: IconImage = { bytes: sized, contentType: sniffed.contentType };
    return Option.some({ image, size: null, proportions: svgProportions(safe) });
  }
  const size = sniffed.size;
  if (size === null || Math.max(size.width, size.height) < MIN_ICON_PIXELS) return Option.none();
  if (!fitsDecodeLimit(size)) return Option.none();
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
  const fetched = yield* fetchLimited(client, url, MAX_IMAGE_BYTES);
  return Option.flatMap(fetched, (found) => acceptImage(found.bytes));
});

const fetchImage = Effect.fn("SenderIcons.fetchImage")(function* (
  client: PublicHttpClient,
  url: string,
) {
  const found = yield* fetchFound(client, url);
  return Option.map(found, (entry) => entry.image);
});

/** The picture the person chose on Gravatar, or nothing: `d=404` turns the default art off. */
export const gravatarIcon = Effect.fn("SenderIcons.gravatar")(function* (
  client: PublicHttpClient,
  address: string,
) {
  const hash = NodeCrypto.createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
  return yield* fetchImage(
    client,
    `https://gravatar.com/avatar/${hash}?s=${GRAVATAR_PIXELS}&d=404`,
  );
});

const readTxt = (name: string) =>
  Effect.tryPromise({
    try: () => NodeDns.resolveTxt(name),
    catch: () => noRecords,
  }).pipe(
    Effect.timeout(DNS_TIMEOUT),
    Effect.map((records) => records.map((parts) => parts.join(""))),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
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
  const location = bimiLogoUrl(yield* readTxt(`default._bimi.${organisation}`));
  if (location === null) return Option.none<IconImage>();
  const image = yield* fetchImage(client, location);
  return Option.filter(image, (found) => found.contentType === "image/svg+xml");
});

interface SiteCandidate {
  readonly url: string;
  /** Pixels the page declares, with SVG and touch icons ranked as large. */
  readonly score: number;
}

const LINK_TAG = /<link\b[^>]*>/gi;
const PAGE_IMAGE_TAG = /<(meta|link|img)\b[^>]*>/gi;
const PAGE_IMAGE_ADDRESS: Record<string, string> = { meta: "content", link: "href", img: "src" };
const BASE_TAG = /<base\b[^>]*>/i;
const SVG_SCORE = 256;
const TOUCH_ICON_SCORE = 180;
const UNSIZED_ICON_SCORE = 32;
const MAX_MANIFEST_CANDIDATES = 2;

function attributeOf(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  if (match === null) return null;
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function largestDeclaredSize(sizes: string | null): number | null {
  if (sizes === null) return null;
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
  return type?.toLowerCase() === "image/svg+xml" || /\.svg(\?|#|$)/i.test(href);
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

export function siteDeclarations(html: string, pageUrl: string): SiteDeclarations {
  const baseHref = attributeOf(BASE_TAG.exec(html)?.[0] ?? "", "href");
  const base = (baseHref === null ? null : resolve(baseHref, pageUrl)) ?? pageUrl;
  const declared: Array<SiteCandidate> = [];
  let manifest: string | null = null;
  for (const [tag] of html.matchAll(LINK_TAG)) {
    const rel = attributeOf(tag, "rel");
    const href = attributeOf(tag, "href");
    if (rel === null || href === null || href.trim() === "") continue;
    const url = resolve(href.trim(), base);
    if (url === null) continue;
    if (manifest === null && rel.toLowerCase().split(/\s+/).includes("manifest")) {
      manifest = url;
      continue;
    }
    const score = scoreOf(rel, href, attributeOf(tag, "type"), attributeOf(tag, "sizes"));
    if (score === null || score < MIN_ICON_PIXELS) continue;
    declared.push({ url, score });
  }
  let pageImage: string | null = null;
  for (const [tag, name] of html.matchAll(PAGE_IMAGE_TAG)) {
    if (attributeOf(tag, "itemprop")?.toLowerCase() !== "image") continue;
    const address = attributeOf(tag, PAGE_IMAGE_ADDRESS[(name ?? "").toLowerCase()] ?? "content");
    pageImage = address === null ? null : resolve(address.trim(), base);
    break;
  }
  return { icons: rankedUrls(declared, MAX_SITE_CANDIDATES), manifest, pageImage };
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

const homePage = Effect.fn("SenderIcons.homePage")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  for (const url of [`https://${organisation}/`, `https://www.${organisation}/`]) {
    const page = yield* fetchPageHead(client, url, MAX_PAGE_BYTES);
    if (Option.isSome(page)) return page;
  }
  return Option.none<Fetched>();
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

/** The sharpest image one search has found so far, kept when the search runs out of time. */
class SearchProgress {
  best = Option.none<FoundImage>();

  /** Keeps the image if it is the sharpest yet, and says whether that is sharp enough to stop. */
  consider(found: Option.Option<FoundImage>): boolean {
    this.best = sharpest([this.best, found]);
    return isSharp(this.best);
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
  const manifest = yield* fetchLimited(client, manifestUrl, MAX_MANIFEST_BYTES);
  if (Option.isNone(manifest)) return false;
  const text = new TextDecoder().decode(manifest.value.bytes);
  return yield* tryEach(client, manifestIcons(text, manifest.value.url), progress);
});

const tryPageImage = Effect.fn("SenderIcons.tryPageImage")(function* (
  client: PublicHttpClient,
  pageImage: string | null,
  progress: SearchProgress,
) {
  if (pageImage === null) return false;
  const found = yield* fetchFound(client, pageImage);
  return progress.consider(Option.filter(found, isSquare));
});

const searchWebsite = Effect.fn("SenderIcons.searchWebsite")(function* (
  client: PublicHttpClient,
  organisation: string,
  progress: SearchProgress,
) {
  const page = yield* homePage(client, organisation);
  const html = Option.match(page, {
    onNone: () => "",
    onSome: (found) => new TextDecoder().decode(found.bytes),
  });
  const pageUrl = Option.match(page, {
    onNone: () => `https://${organisation}/`,
    onSome: (found) => found.url,
  });
  const declarations = siteDeclarations(html, pageUrl);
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
 * When the search runs out of time, the sharpest image found by then is the answer.
 */
export const websiteIcon = Effect.fn("SenderIcons.website")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  const progress = new SearchProgress();
  yield* searchWebsite(client, organisation, progress).pipe(
    Effect.timeoutOption(SITE_SEARCH_BUDGET),
  );
  return Option.map(progress.best, (found) => found.image);
});
