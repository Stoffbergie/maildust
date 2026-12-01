// @effect-diagnostics nodeBuiltinImport:off -- A picture is written under a random temporary name before it is published.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

interface CachedFile {
  readonly size: number;
  usedAt: number;
}

const TEMPORARY_PREFIX = ".publishing-";

/**
 * Pictures made from attachments, kept on disk under a size limit and named by a hash of what
 * they were made from. Admission happens under one lock: room is made first, least recently used
 * first, and a picture is cached only if room could be made, so the folder never goes over the
 * limit. Space counts as freed only once a file is really gone. A picture is written under a
 * temporary name and published with a rename, so a reader sees a whole picture or none.
 */
export const makeRenderCache = Effect.fn("RenderCache.make")(function* (
  directory: string,
  limitBytes: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const lock = yield* Semaphore.make(1);
  const files = new Map<string, CachedFile>();
  let totalBytes = 0;

  yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(Effect.ignore);
  const names = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  for (const name of names) {
    const path = `${directory}/${name}`;
    if (name.startsWith(TEMPORARY_PREFIX)) {
      yield* fileSystem.remove(path).pipe(Effect.ignore);
      continue;
    }
    const info = yield* fileSystem.stat(path).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") continue;
    const usedAt = Option.match(info.value.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    files.set(name, { size: Number(info.value.size), usedAt });
    totalBytes += Number(info.value.size);
  }

  const removed = (name: string) =>
    fileSystem.remove(`${directory}/${name}`).pipe(
      Effect.as(true),
      Effect.catchTag("PlatformError", (error) => Effect.succeed(error.reason._tag === "NotFound")),
    );

  /** Lets go of the least recently used pictures until `incoming` more bytes fit. */
  const makeRoom = Effect.fn("RenderCache.makeRoom")(function* (incoming: number) {
    if (incoming > limitBytes) return false;
    const oldestFirst = [...files.entries()].toSorted(
      ([, left], [, right]) => left.usedAt - right.usedAt,
    );
    for (const [name, file] of oldestFirst) {
      if (totalBytes + incoming <= limitBytes) return true;
      if (!(yield* removed(name))) continue;
      files.delete(name);
      totalBytes -= file.size;
    }
    return totalBytes + incoming <= limitBytes;
  });

  const read = Effect.fn("RenderCache.read")(function* (name: string) {
    if (!files.has(name)) return Option.none<Uint8Array>();
    const bytes = yield* fileSystem.readFile(`${directory}/${name}`).pipe(Effect.option);
    const now = yield* Clock.currentTimeMillis;
    const known = files.get(name);
    if (Option.isSome(bytes) && known !== undefined) known.usedAt = now;
    return bytes;
  });

  /**
   * Writes the picture under a temporary name, renames it into place and counts it, as one step
   * that a cancelled request cannot cut short; the temporary file is removed whatever happens.
   */
  const publish = (name: string, bytes: Uint8Array) => {
    const temporary = `${directory}/${TEMPORARY_PREFIX}${NodeCrypto.randomBytes(8).toString("hex")}`;
    return Effect.gen(function* () {
      const published = yield* fileSystem
        .writeFile(temporary, bytes, { mode: 0o600, flag: "wx" })
        .pipe(
          Effect.andThen(fileSystem.rename(temporary, `${directory}/${name}`)),
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (!published) return;
      files.set(name, { size: bytes.length, usedAt: yield* Clock.currentTimeMillis });
      totalBytes += bytes.length;
    }).pipe(
      Effect.ensuring(fileSystem.remove(temporary).pipe(Effect.ignore)),
      Effect.uninterruptible,
    );
  };

  const admit = (name: string, bytes: Uint8Array) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (files.has(name)) return;
        if (!(yield* makeRoom(bytes.length))) return;
        yield* publish(name, bytes);
      }),
    );

  const usedBytes = Effect.sync(() => totalBytes);

  return { read, admit, usedBytes };
});
