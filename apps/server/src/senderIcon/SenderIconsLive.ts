// @effect-diagnostics nodeBuiltinImport:off -- Cache file names for addresses are SHA-256 hashes.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";

import { layerHttpClient, onlyPublicHosts } from "../net/publicHosts.ts";
import { readPhoto, readPhotoIndex } from "./contactPhotos.ts";
import { checkedImage, contentTypeOfExtension, extensionOf, type IconImage } from "./iconImage.ts";
import { bimiIcon, gravatarIcon, websiteIcon } from "./iconSources.ts";
import { senderDomainOf } from "./senderDomain.ts";
import * as SenderIcons from "./SenderIcons.ts";

const NOTHING_EXTENSION = "none";
/** Named for the rules that chose the icons in it, so answers chosen by older rules are not used. */
const CACHE_FOLDER = "sender-icons-v2";
const FOUND_FRESH_MILLIS = 30 * 24 * 60 * 60 * 1000;
const NOTHING_FRESH_MILLIS = 7 * 24 * 60 * 60 * 1000;
const CONTACTS_FRESH_MILLIS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT = "12 seconds";
const MAX_CONCURRENT_LOOKUPS = 6;
const MAX_ICON_REDIRECTS = 5;
const MEMORY_CAPACITY = 5_000;
const MEMORY_LIFETIME = "1 hour";

interface CachedFile {
  readonly name: string;
  readonly modifiedMillis: number;
}

type PhotoIndex = ReturnType<typeof readPhotoIndex>;

function addressKey(address: string): string {
  return `address-${NodeCrypto.createHash("sha256").update(address).digest("hex")}`;
}

function domainKey(organisation: string): string {
  return `domain-${organisation}`;
}

function splitName(name: string): { readonly key: string; readonly extension: string } | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return { key: name.slice(0, dot), extension: name.slice(dot + 1) };
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const client = onlyPublicHosts(yield* HttpClient.HttpClient).pipe(
    HttpClient.followRedirects(MAX_ICON_REDIRECTS),
  );
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Mailbridge/${CACHE_FOLDER}`;
  const addressBookRoot = `${home}/Library/Application Support/AddressBook`;
  const lookups = yield* Semaphore.make(MAX_CONCURRENT_LOOKUPS);

  const onDisk = new Map<string, CachedFile>();
  yield* fileSystem.makeDirectory(directory, { recursive: true }).pipe(Effect.ignore);
  const names = yield* fileSystem
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const name of names) {
    const parts = splitName(name);
    if (parts === null) continue;
    const info = yield* fileSystem.stat(`${directory}/${name}`).pipe(Effect.option);
    const modified = Option.flatMap(info, (found) => found.mtime);
    if (Option.isNone(modified)) continue;
    onDisk.set(parts.key, { name, modifiedMillis: modified.value.getTime() });
  }

  let photoIndex: PhotoIndex = new Map();
  let photoIndexReadAt = Number.NEGATIVE_INFINITY;

  const contactPhoto = Effect.fn("SenderIconsLive.contactPhoto")(function* (address: string) {
    const now = yield* Clock.currentTimeMillis;
    if (now - photoIndexReadAt > CONTACTS_FRESH_MILLIS) {
      photoIndex = readPhotoIndex(addressBookRoot);
      photoIndexReadAt = now;
    }
    const location = photoIndex.get(address);
    if (location === undefined) return Option.none<IconImage>();
    const bytes = readPhoto(location);
    const photo = bytes === null ? null : checkedImage(bytes);
    return photo === null ? Option.none<IconImage>() : Option.some(photo);
  });

  /**
   * Some(answer) when the disk holds a fresh answer for the key, where the answer may be nothing.
   * A stored picture is checked again as it is read, so one kept under older rules that would
   * now be refused counts as no answer and is looked up afresh.
   */
  const readCached = Effect.fn("SenderIconsLive.readCached")(function* (key: string) {
    const cached = onDisk.get(key);
    if (cached === undefined) return Option.none<Option.Option<IconImage>>();
    const parts = splitName(cached.name);
    const now = yield* Clock.currentTimeMillis;
    const isNothing = parts?.extension === NOTHING_EXTENSION;
    const freshFor = isNothing ? NOTHING_FRESH_MILLIS : FOUND_FRESH_MILLIS;
    if (parts === null || now - cached.modifiedMillis > freshFor) {
      return Option.none<Option.Option<IconImage>>();
    }
    if (isNothing) return Option.some(Option.none<IconImage>());
    const contentType = contentTypeOfExtension(parts.extension);
    if (contentType === null) return Option.none<Option.Option<IconImage>>();
    const bytes = yield* fileSystem.readFile(`${directory}/${cached.name}`).pipe(Effect.option);
    if (Option.isNone(bytes)) return Option.none<Option.Option<IconImage>>();
    const checked = checkedImage(bytes.value);
    if (checked === null || checked.contentType !== contentType) {
      return Option.none<Option.Option<IconImage>>();
    }
    return Option.some(Option.some(checked));
  });

  const writeCached = Effect.fn("SenderIconsLive.writeCached")(function* (
    key: string,
    answer: Option.Option<IconImage>,
  ) {
    const extension = Option.match(answer, {
      onNone: () => NOTHING_EXTENSION,
      onSome: (image) => extensionOf(image.contentType),
    });
    const name = `${key}.${extension}`;
    const bytes = Option.match(answer, {
      onNone: () => new Uint8Array(),
      onSome: (image) => image.bytes,
    });
    const previous = onDisk.get(key);
    yield* fileSystem.writeFile(`${directory}/${name}`, bytes);
    if (previous !== undefined && previous.name !== name) {
      yield* fileSystem.remove(`${directory}/${previous.name}`).pipe(Effect.ignore);
    }
    onDisk.set(key, { name, modifiedMillis: yield* Clock.currentTimeMillis });
  });

  /** The disk's answer when fresh, otherwise one lookup under the concurrency limit, then saved. */
  const cachedOrLookUp = Effect.fn("SenderIconsLive.cachedOrLookUp")(function* (
    key: string,
    lookUp: Effect.Effect<Option.Option<IconImage>>,
  ) {
    const cached = yield* readCached(key);
    if (Option.isSome(cached)) return cached.value;
    const answer = yield* lookups.withPermits(1)(
      lookUp.pipe(
        Effect.timeout(LOOKUP_TIMEOUT),
        Effect.orElseSucceed(() => Option.none<IconImage>()),
      ),
    );
    yield* writeCached(key, answer).pipe(
      Effect.catch(() => Effect.logWarning("A sender icon could not be cached.")),
    );
    return answer;
  });

  const brandIcon = (organisation: string) =>
    cachedOrLookUp(
      domainKey(organisation),
      Effect.gen(function* () {
        const [logo, siteIcon] = yield* Effect.all(
          [bimiIcon(client, organisation), websiteIcon(client, organisation)],
          { concurrency: 2 },
        );
        return Option.isSome(logo) ? logo : siteIcon;
      }),
    );

  const brands = yield* Cache.make({
    capacity: MEMORY_CAPACITY,
    timeToLive: MEMORY_LIFETIME,
    lookup: brandIcon,
  });

  const lookUpAddress = Effect.fn("SenderIconsLive.lookUpAddress")(function* (address: string) {
    const photo = yield* contactPhoto(address);
    if (Option.isSome(photo)) return photo;
    const domain = senderDomainOf(address);
    if (domain === null) return Option.none<IconImage>();
    const personal = cachedOrLookUp(addressKey(address), gravatarIcon(client, address));
    if (domain.isPublicProvider) return yield* personal;
    const [own, brand] = yield* Effect.all([personal, Cache.get(brands, domain.organisation)], {
      concurrency: 2,
    });
    return Option.isSome(own) ? own : brand;
  });

  const addresses = yield* Cache.make({
    capacity: MEMORY_CAPACITY,
    timeToLive: MEMORY_LIFETIME,
    lookup: lookUpAddress,
  });

  return SenderIcons.SenderIcons.of({
    iconFor: Effect.fn("SenderIconsLive.iconFor")(function* (address: string) {
      return yield* Cache.get(addresses, address.trim().toLowerCase());
    }),
  });
});

/** Looks icons up lazily, a few at a time, and keeps every answer on disk, nothing included. */
export const layer = Layer.effect(SenderIcons.SenderIcons, make).pipe(
  Layer.provide(Layer.merge(layerHttpClient, NodeServices.layer)),
);
