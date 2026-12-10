import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LOCAL_ACTIVITY_KEPT,
  LocalActivityEntry,
  type LocalActivity as LocalActivityList,
  type LocalActivityItem,
  type LocalActivityPage,
  type LocalConnectionId,
} from "@maildust/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

/**
 * The calls connections make, for the owner to look back on: when, which connection and
 * operation, how many handles, whether it was a dry run and how it ended. Never a subject, body
 * or address.
 */
export class LocalActivity extends Context.Service<
  LocalActivity,
  {
    readonly record: (entry: LocalActivityEntry) => Effect.Effect<void>;
    /** Every connection's calls, newest first. */
    readonly list: Effect.Effect<LocalActivityList>;
    /** One connection's own calls, newest first. */
    readonly forConnection: (
      id: LocalConnectionId,
      limit: number,
      offset?: number,
    ) => Effect.Effect<LocalActivityPage>;
  }
>()("@maildust/server/localAccess/LocalActivity") {}

const REAL_FILE_NAME = "local-activity.jsonl";
const SAMPLE_FILE_NAME = "local-activity-sample.jsonl";
const OWNER_ONLY = 0o600;

const EntryJson = Schema.fromJsonString(LocalActivityEntry);
const decodeLine = Schema.decodeUnknownOption(EntryJson);
const encodeLine = Schema.encodeSync(EntryJson);

function linesOf(entries: ReadonlyArray<LocalActivityEntry>): string {
  return entries.map((entry) => `${encodeLine(entry)}\n`).join("");
}

function readLines(text: string): ReadonlyArray<LocalActivityEntry> {
  return text.split("\n").flatMap((line) => Option.toArray(decodeLine(line)));
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const inFile = yield* fileSystem.readFileString(path).pipe(
    Effect.map(readLines),
    Effect.orElseSucceed((): ReadonlyArray<LocalActivityEntry> => []),
  );
  const entries = yield* Ref.make(inFile.slice(-LOCAL_ACTIVITY_KEPT));
  const linesInFile = yield* Ref.make(inFile.length);
  const written = yield* Ref.make(inFile.slice(-LOCAL_ACTIVITY_KEPT));
  const pending = yield* Queue.unbounded<LocalActivityEntry>();

  const rewrite = Effect.fn("LocalActivity.rewrite")(function* (
    kept: ReadonlyArray<LocalActivityEntry>,
  ) {
    const temporary = `${path}.tmp`;
    yield* fileSystem.writeFileString(temporary, linesOf(kept), { mode: OWNER_ONLY });
    yield* fileSystem.chmod(temporary, OWNER_ONLY);
    yield* fileSystem.rename(temporary, path);
    yield* Ref.set(linesInFile, kept.length);
  });

  const append = Effect.fn("LocalActivity.append")(function* (entry: LocalActivityEntry) {
    yield* fileSystem.writeFileString(path, linesOf([entry]), { flag: "a", mode: OWNER_ONLY });
    yield* fileSystem.chmod(path, OWNER_ONLY);
    yield* Ref.update(linesInFile, (count) => count + 1);
  });

  const write = Effect.fn("LocalActivity.write")(
    function* (entry: LocalActivityEntry) {
      const kept = yield* Ref.updateAndGet(written, (current) =>
        [...current, entry].slice(-LOCAL_ACTIVITY_KEPT),
      );
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const tooLong = (yield* Ref.get(linesInFile)) >= LOCAL_ACTIVITY_KEPT * 2;
      yield* tooLong ? rewrite(kept) : append(entry);
    },
    Effect.catch(() => Effect.logWarning("A call could not be added to the activity log.")),
    Effect.uninterruptible,
  );
  yield* Effect.addFinalizer(() =>
    Queue.clear(pending).pipe(Effect.flatMap((left) => Effect.forEach(left, write))),
  );
  yield* Effect.forkScoped(Effect.forever(Queue.take(pending).pipe(Effect.flatMap(write))));

  const record = (entry: LocalActivityEntry) =>
    Ref.update(entries, (current) => [...current, entry].slice(-LOCAL_ACTIVITY_KEPT)).pipe(
      Effect.andThen(Queue.offer(pending, entry)),
      Effect.asVoid,
    );

  const newestFirst = Effect.map(Ref.get(entries), (kept) => [...kept].reverse());

  const forConnection = (id: LocalConnectionId, limit: number, offset = 0) =>
    Effect.map(newestFirst, (all): LocalActivityPage => {
      const own = all.filter((entry) => entry.connectionId === id);
      const slice = own.slice(offset, offset + limit);
      const nextOffset = offset + slice.length < own.length ? offset + slice.length : undefined;
      return {
        entries: slice.map((entry): LocalActivityItem => ({
          at: entry.at,
          operation: entry.operation,
          ...(entry.targets === 0 ? {} : { targets: entry.targets }),
          ...(entry.dryRun ? { dryRun: true as const } : {}),
          outcome: entry.outcome,
          ...(entry.durationMillis === undefined ? {} : { durationMillis: entry.durationMillis }),
        })),
        ...(nextOffset === undefined ? {} : { nextOffset }),
      };
    });

  return LocalActivity.of({
    record,
    list: Effect.map(newestFirst, (all) => ({ entries: all })),
    forConnection,
  });
});

/** The log kept in Maildust's application support folder, readable by the owner only. */
export const layer = Layer.effect(LocalActivity, make).pipe(Layer.provide(NodeServices.layer));
