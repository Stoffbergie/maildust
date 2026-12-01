// @effect-diagnostics nodeBuiltinImport:off -- Cache file names for addresses are SHA-256 hashes.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
const REFUSED_EXTENSION = "refused";
/** Named for the rules that chose the icons in it, so answers chosen by older rules are not used. */
const CACHE_FOLDER = "sender-icons-v2";
/** The folder the previous rules kept their pictures in, read only to rescue a picture. */
const PREVIOUS_CACHE_FOLDER = "sender-icons";
const FOUND_FRESH_MILLIS = 30 * 24 * 60 * 60 * 1000;
const NOTHING_FRESH_MILLIS = 7 * 24 * 60 * 60 * 1000;
/** A site that refused us is asked again after a day, not every session nor every week. */
const REFUSED_FRESH_MILLIS = 24 * 60 * 60 * 1000;
const CONTACTS_FRESH_MILLIS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT = "12 seconds";
const MAX_CONCURRENT_LOOKUPS = 6;
const MAX_ICON_REDIRECTS = 5;
const MEMORY_CAPACITY = 5_000;
const MEMORY_LIFETIME = "1 hour";
/** How long an unanswered lookup is kept before the sender is looked up again. */
const UNANSWERED_LIFETIME = "2 minutes";
const UNANSWERED_NOTHING: SenderIcons.IconAnswer = { image: Option.none(), outcome: "unanswered" };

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

/** A picture, a settled nothing or a refusal can be remembered; an unanswered lookup cannot. */
function isWorthKeeping(answer: SenderIcons.IconAnswer): boolean {
  return Option.isSome(answer.image) || answer.outcome !== "unanswered";
}

function lifetimeOf(exit: Exit.Exit<SenderIcons.IconAnswer>): Duration.Input {
  return Exit.isSuccess(exit) && isWorthKeeping(exit.value) ? MEMORY_LIFETIME : UNANSWERED_LIFETIME;
}

function freshMillisFor(extension: string): number {
  if (extension === NOTHING_EXTENSION) return NOTHING_FRESH_MILLIS;
  if (extension === REFUSED_EXTENSION) return REFUSED_FRESH_MILLIS;
  return FOUND_FRESH_MILLIS;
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

  const previousDirectory = `${home}/Library/Application Support/Mailbridge/${PREVIOUS_CACHE_FOLDER}`;
  const previousPictures = new Map<string, string>();
  const previousNames = yield* fileSystem
    .readDirectory(previousDirectory)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const name of previousNames) {
    const parts = splitName(name);
    if (parts === null || contentTypeOfExtension(parts.extension) === null) continue;
    previousPictures.set(parts.key, name);
  }

  /**
   * The picture the previous rules kept for a key, when it still passes today's checks. Each key
   * is tried once; whatever happens, the previous folder is left as it was.
   */
  const previousPicture = Effect.fn("SenderIconsLive.previousPicture")(function* (key: string) {
    const name = previousPictures.get(key);
    if (name === undefined) return Option.none<IconImage>();
    previousPictures.delete(key);
    const contentType = contentTypeOfExtension(splitName(name)?.extension ?? "");
    const bytes = yield* fileSystem.readFile(`${previousDirectory}/${name}`).pipe(Effect.option);
    if (Option.isNone(bytes)) return Option.none<IconImage>();
    const checked = checkedImage(bytes.value);
    if (checked === null || checked.contentType !== contentType) return Option.none<IconImage>();
    return Option.some(checked);
  });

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
    if (cached === undefined) return Option.none<SenderIcons.IconAnswer>();
    const parts = splitName(cached.name);
    const now = yield* Clock.currentTimeMillis;
    if (parts === null || now - cached.modifiedMillis > freshMillisFor(parts.extension)) {
      return Option.none<SenderIcons.IconAnswer>();
    }
    if (parts.extension === NOTHING_EXTENSION) {
      return Option.some<SenderIcons.IconAnswer>({ image: Option.none(), outcome: "settled" });
    }
    if (parts.extension === REFUSED_EXTENSION) {
      return Option.some<SenderIcons.IconAnswer>({ image: Option.none(), outcome: "refused" });
    }
    const contentType = contentTypeOfExtension(parts.extension);
    if (contentType === null) return Option.none<SenderIcons.IconAnswer>();
    const bytes = yield* fileSystem.readFile(`${directory}/${cached.name}`).pipe(Effect.option);
    if (Option.isNone(bytes)) return Option.none<SenderIcons.IconAnswer>();
    const checked = checkedImage(bytes.value);
    if (checked === null || checked.contentType !== contentType) {
      return Option.none<SenderIcons.IconAnswer>();
    }
    return Option.some<SenderIcons.IconAnswer>({ image: Option.some(checked), outcome: "settled" });
  });

  const writeCached = Effect.fn("SenderIconsLive.writeCached")(function* (
    key: string,
    answer: SenderIcons.IconAnswer,
  ) {
    const nothingExtension = answer.outcome === "refused" ? REFUSED_EXTENSION : NOTHING_EXTENSION;
    const extension = Option.match(answer.image, {
      onNone: () => nothingExtension,
      onSome: (image) => extensionOf(image.contentType),
    });
    const name = `${key}.${extension}`;
    const bytes = Option.match(answer.image, {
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

  /**
   * The disk's answer when fresh, otherwise one lookup under the concurrency limit, its time limit
   * starting when the lookup does. A picture is saved, nothing is saved for a week when every
   * source answered, and a refusal for a day; nothing from a lookup that did not finish leaves the
   * disk as it was, so the sender is looked up again rather than remembered as having nothing.
   * When the answer is nothing, a picture the previous rules kept for the key is used instead if
   * it still passes today's checks, and saved; a picture found today always wins.
   */
  const cachedOrLookUp = Effect.fn("SenderIconsLive.cachedOrLookUp")(function* (
    key: string,
    lookUp: Effect.Effect<SenderIcons.IconAnswer>,
  ) {
    const cached = yield* readCached(key);
    let answer = Option.isSome(cached)
      ? cached.value
      : yield* lookups.withPermits(1)(
          lookUp.pipe(
            Effect.timeout(LOOKUP_TIMEOUT),
            Effect.orElseSucceed(() => UNANSWERED_NOTHING),
          ),
        );
    let shouldSave = Option.isNone(cached) && isWorthKeeping(answer);
    if (Option.isNone(answer.image)) {
      const rescued = yield* previousPicture(key);
      if (Option.isSome(rescued)) {
        answer = { image: rescued, outcome: "settled" };
        shouldSave = true;
      }
    }
    if (shouldSave) {
      yield* writeCached(key, answer).pipe(
        Effect.catch(() => Effect.logWarning("A sender icon could not be cached.")),
      );
    }
    return answer;
  });

  const brandIcon = (organisation: string) =>
    cachedOrLookUp(
      domainKey(organisation),
      Effect.gen(function* () {
        const [logo, site] = yield* Effect.all(
          [bimiIcon(client, organisation), websiteIcon(client, organisation)],
          { concurrency: 2 },
        );
        if (Option.isSome(logo.value)) return { image: logo.value, outcome: "settled" as const };
        return { image: site.image, outcome: SenderIcons.lessCertain(site.outcome, logo.outcome) };
      }),
    );

  const brands = yield* Cache.makeWith(brandIcon, {
    capacity: MEMORY_CAPACITY,
    timeToLive: lifetimeOf,
  });

  /**
   * A personal picture wins over the organisation's, so a brand logo is settled only once the
   * personal lookup has settled too.
   */
  const lookUpAddress = Effect.fn("SenderIconsLive.lookUpAddress")(function* (address: string) {
    const photo = yield* contactPhoto(address);
    if (Option.isSome(photo)) return { image: photo, outcome: "settled" as const };
    const domain = senderDomainOf(address);
    if (domain === null) return { image: Option.none<IconImage>(), outcome: "settled" as const };
    const personal = cachedOrLookUp(addressKey(address), gravatarIcon(client, address));
    if (domain.isPublicProvider) return yield* personal;
    const [own, brand] = yield* Effect.all([personal, Cache.get(brands, domain.organisation)], {
      concurrency: 2,
    });
    if (Option.isSome(own.image)) return own;
    return { image: brand.image, outcome: SenderIcons.lessCertain(own.outcome, brand.outcome) };
  });

  const addresses = yield* Cache.makeWith(lookUpAddress, {
    capacity: MEMORY_CAPACITY,
    timeToLive: lifetimeOf,
  });

  return SenderIcons.SenderIcons.of({
    iconFor: Effect.fn("SenderIconsLive.iconFor")(function* (address: string) {
      return yield* Cache.get(addresses, address.trim().toLowerCase());
    }),
  });
});

/**
 * The service over a given HTTP client, which it still wraps so that only public addresses are
 * reached.
 */
export const layerWith = (httpClient: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.effect(SenderIcons.SenderIcons, make).pipe(
    Layer.provide(Layer.merge(httpClient, NodeServices.layer)),
  );

/** Looks icons up lazily, a few at a time, and keeps every settled answer on disk, nothing included. */
export const layer = layerWith(layerHttpClient);
