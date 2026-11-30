// @effect-diagnostics nodeBuiltinImport:off -- BIMI is a DNS TXT record and Gravatar keys on a SHA-256 hash.
import * as NodeCrypto from "node:crypto";
import * as NodeDns from "node:dns/promises";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpClientRequest } from "effect/http";

import type { PublicHttpClient } from "../net/publicHosts.ts";

import { sanitiseSvg, sniffImage, type IconImage } from "./iconImage.ts";

const FETCH_TIMEOUT = "4 seconds";
const DNS_TIMEOUT = "3 seconds";
const MAX_IMAGE_BYTES = 512 * 1024;
const MAX_PAGE_BYTES = 768 * 1024;
/** Smaller icons look worse than the monogram the interface draws instead. */
const MIN_ICON_PIXELS = 32;
const GRAVATAR_PIXELS = 160;
const MAX_SITE_CANDIDATES = 4;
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

/**
 * A GET with a time limit and a byte limit, read as a stream so a huge body is cut off early.
 * The client refuses anything but a public HTTPS address, on every redirect too.
 */
export const fetchLimited = Effect.fn("SenderIcons.fetchLimited")(function* (
  client: PublicHttpClient,
  url: string,
  maxBytes: number,
) {
  const request = HttpClientRequest.get(url).pipe(
    HttpClientRequest.setHeader("user-agent", BROWSER_USER_AGENT),
    HttpClientRequest.setHeader("accept", "image/*,text/html;q=0.9,*/*;q=0.5"),
    HttpClientRequest.setHeader("accept-encoding", "identity"),
  );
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

/** Keeps only real images big enough to look good, with SVG made unable to run anything. */
function acceptImage(bytes: Uint8Array): Option.Option<IconImage> {
  const sniffed = sniffImage(bytes);
  if (sniffed === null) return Option.none();
  if (sniffed.contentType === "image/svg+xml") {
    const safe = sanitiseSvg(bytes);
    return safe === null
      ? Option.none()
      : Option.some({ bytes: safe, contentType: sniffed.contentType });
  }
  if (sniffed.pixels === null || sniffed.pixels < MIN_ICON_PIXELS) return Option.none();
  return Option.some({ bytes, contentType: sniffed.contentType });
}

const fetchImage = Effect.fn("SenderIcons.fetchImage")(function* (
  client: PublicHttpClient,
  url: string,
) {
  const fetched = yield* fetchLimited(client, url, MAX_IMAGE_BYTES);
  return Option.flatMap(fetched, (found) => acceptImage(found.bytes));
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
const BASE_TAG = /<base\b[^>]*>/i;
const SVG_SCORE = 256;
const TOUCH_ICON_SCORE = 180;
const UNSIZED_ICON_SCORE = 32;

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
  const isSvg = type?.toLowerCase() === "image/svg+xml" || /\.svg(\?|#|$)/i.test(href);
  if (isSvg) return SVG_SCORE;
  const declared = largestDeclaredSize(sizes);
  if (declared !== null) return declared;
  if (isTouchIcon) return TOUCH_ICON_SCORE;
  return UNSIZED_ICON_SCORE;
}

/** The icons a home page declares, largest first, then the usual fixed addresses. */
export function siteIconCandidates(html: string, pageUrl: string): ReadonlyArray<string> {
  const baseHref = attributeOf(BASE_TAG.exec(html)?.[0] ?? "", "href");
  const base = (baseHref === null ? null : resolve(baseHref, pageUrl)) ?? pageUrl;
  const declared: Array<SiteCandidate> = [];
  for (const [tag] of html.matchAll(LINK_TAG)) {
    const rel = attributeOf(tag, "rel");
    const href = attributeOf(tag, "href");
    if (rel === null || href === null || href.trim() === "") continue;
    const score = scoreOf(rel, href, attributeOf(tag, "type"), attributeOf(tag, "sizes"));
    const url = resolve(href.trim(), base);
    if (score === null || score < MIN_ICON_PIXELS || url === null) continue;
    declared.push({ url, score });
  }
  const ranked = declared
    .toSorted((left, right) => right.score - left.score)
    .map((entry) => entry.url);
  const origin = new URL(pageUrl).origin;
  const fallbacks = [`${origin}/apple-touch-icon.png`, `${origin}/favicon.ico`];
  return [...new Set([...ranked.slice(0, MAX_SITE_CANDIDATES), ...fallbacks])];
}

const homePage = Effect.fn("SenderIcons.homePage")(function* (
  client: PublicHttpClient,
  organisation: string,
) {
  for (const url of [`https://${organisation}/`, `https://www.${organisation}/`]) {
    const page = yield* fetchLimited(client, url, MAX_PAGE_BYTES);
    if (Option.isSome(page)) return page;
  }
  return Option.none<Fetched>();
});

/** The website's largest declared icon: a touch icon or SVG before a small favicon. */
export const websiteIcon = Effect.fn("SenderIcons.website")(function* (
  client: PublicHttpClient,
  organisation: string,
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
  for (const candidate of siteIconCandidates(html, pageUrl)) {
    const image = yield* fetchImage(client, candidate);
    if (Option.isSome(image)) return image;
  }
  return Option.none<IconImage>();
});
