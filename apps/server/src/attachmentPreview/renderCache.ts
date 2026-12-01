import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

interface CachedFile {
  readonly size: number;
  usedAt: number;
}

/**
 * Pictures made from attachments, kept on disk under a size limit and named by a hash of what
 * they were made from. Adding a picture and letting go of the least recently used ones happen
 * under one lock, so the folder never stays over the limit, and space counts as freed only once
 * its file is really gone.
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
    const info = yield* fileSystem.stat(`${directory}/${name}`).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") continue;
    const usedAt = Option.match(info.value.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    files.set(name, { size: Number(info.value.size), usedAt });
    totalBytes += Number(info.value.size);
  }

  const evictOverLimit = Effect.fn("RenderCache.evictOverLimit")(function* (keep: string) {
    const oldestFirst = [...files.entries()]
      .filter(([name]) => name !== keep)
      .toSorted(([, left], [, right]) => left.usedAt - right.usedAt);
    for (const [name, file] of oldestFirst) {
      if (totalBytes <= limitBytes) return;
      const removed = yield* fileSystem.remove(`${directory}/${name}`).pipe(
        Effect.as(true),
        Effect.catchTag("PlatformError", (error) =>
          Effect.succeed(error.reason._tag === "NotFound"),
        ),
      );
      if (!removed) continue;
      files.delete(name);
      totalBytes -= file.size;
    }
  });

  const read = Effect.fn("RenderCache.read")(function* (name: string) {
    if (!files.has(name)) return Option.none<Uint8Array>();
    const bytes = yield* fileSystem.readFile(`${directory}/${name}`).pipe(Effect.option);
    const now = yield* Clock.currentTimeMillis;
    const known = files.get(name);
    if (Option.isSome(bytes) && known !== undefined) known.usedAt = now;
    return bytes;
  });

  const admit = (name: string, bytes: Uint8Array) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const written = yield* fileSystem
          .writeFile(`${directory}/${name}`, bytes, { mode: 0o600 })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (!written) return;
        const previous = files.get(name);
        if (previous !== undefined) totalBytes -= previous.size;
        files.set(name, { size: bytes.length, usedAt: yield* Clock.currentTimeMillis });
        totalBytes += bytes.length;
        yield* evictOverLimit(name);
      }),
    );

  const usedBytes = Effect.sync(() => totalBytes);

  return { read, admit, usedBytes };
});
