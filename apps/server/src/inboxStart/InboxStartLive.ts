import * as NodeServices from "@effect/platform-node/NodeServices";
import { InboxStartNotSavedError, IsoDateTime } from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { InboxStart, type InboxStartState } from "./InboxStart.ts";

const REAL_FILE_NAME = "inbox-start.json";
const SAMPLE_FILE_NAME = "inbox-start-sample.json";
const NOTHING_DECIDED: InboxStartState = { startsAt: null, decided: false };

const StartFile = Schema.Struct({ startsAt: Schema.NullOr(IsoDateTime), decided: Schema.Boolean });
const StartJson = Schema.fromJsonString(StartFile);
const decodeStart = Schema.decodeUnknownEffect(StartJson);
const encodeStart = Schema.encodeEffect(StartJson);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Mailbridge`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const read = exists
    ? yield* fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeStart(text)),
        Effect.result,
      )
    : null;
  let loaded = NOTHING_DECIDED;
  let writable = true;
  if (read !== null && read._tag === "Success") loaded = read.success;
  if (read !== null && read._tag === "Failure") {
    const setAside = `${path}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* fileSystem.rename(path, setAside).pipe(Effect.result);
    if (moved._tag === "Success") {
      yield* Effect.logWarning(
        `Where the inbox starts could not be read; it was set aside as ${setAside}.`,
      );
    } else {
      writable = false;
      yield* Effect.logError(
        "Where the inbox starts could not be read or set aside; it will not be saved over.",
      );
    }
  }
  const current = yield* Ref.make(loaded);
  const writes = yield* Semaphore.make(1);

  const save = Effect.fn("InboxStart.save")(function* (next: InboxStartState) {
    if (!writable) return yield* new InboxStartNotSavedError();
    yield* Effect.gen(function* () {
      const text = yield* encodeStart(next);
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text);
      yield* fileSystem.rename(temporary, path);
    }).pipe(
      Effect.tapError(() => Effect.logWarning("Where the inbox starts could not be saved.")),
      Effect.mapError(() => new InboxStartNotSavedError()),
    );
  });

  return InboxStart.of({
    state: Ref.get(current),
    set: Effect.fn("InboxStart.set")(function* (startsAt) {
      const next: InboxStartState = { startsAt, decided: true };
      yield* save(next);
      yield* Ref.set(current, next);
      yield* watcher.announce([]);
    }, writes.withPermits(1)),
  });
});

/** Where the inbox starts, kept in Mailbridge's application support folder; the made-up mailbox keeps its own file. */
export const layer = Layer.effect(InboxStart, make).pipe(Layer.provide(NodeServices.layer));
