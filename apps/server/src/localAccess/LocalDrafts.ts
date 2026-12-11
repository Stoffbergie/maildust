// @effect-diagnostics nodeBuiltinImport:off -- Queued draft ids use Node's CSPRNG so they stay unique across restarts.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LocalAccessError,
  LocalDraftRequest,
  type LocalDraftOutcome,
  type LocalDraftReport,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

const OPEN_TIMEOUT = Duration.seconds(10);
const WINDOW_DEADLINE_MILLIS = 8_000;
const MAX_QUEUED_DRAFTS = 50;
const OWNER_ONLY = 0o600;
const REAL_FILE_NAME = "queued-drafts.json";
const SAMPLE_FILE_NAME = "queued-drafts-sample.json";

const QueuedDraftsJson = Schema.fromJsonString(
  Schema.Struct({ drafts: Schema.Array(LocalDraftRequest) }),
);
const decodeQueued = Schema.decodeUnknownEffect(QueuedDraftsJson);
const encodeQueued = Schema.encodeEffect(QueuedDraftsJson);

/**
 * Drafts local connections ask the app to open. When a desktop window is listening, the draft
 * opens immediately in the composer; when no window is open (or none confirms in time), the draft
 * is saved on disk and handed off to the top of the owner's inbox the next time Maildust opens.
 */
export class LocalDrafts extends Context.Service<
  LocalDrafts,
  {
    readonly open: (
      request: Omit<LocalDraftRequest, "id" | "openBy" | "queued">,
    ) => Effect.Effect<LocalDraftOutcome, LocalAccessError>;
    /** Whether at least one Maildust desktop window is listening for draft requests. */
    readonly hasWindow: Effect.Effect<boolean>;
    /** Queued drafts followed by live requests, for as long as a window listens. */
    readonly requests: Stream.Stream<LocalDraftRequest>;
    readonly report: (report: LocalDraftReport) => Effect.Effect<void>;
  }
>()("@maildust/server/localAccess/LocalDrafts") {}

const notSaved = new LocalAccessError({
  code: "failed",
  detail: "Maildust could not save the queued draft to disk.",
  next: "Check disk space and permissions for Application Support/Maildust, then try again.",
});

const queueFull = new LocalAccessError({
  code: "unavailable",
  detail: `${MAX_QUEUED_DRAFTS} drafts are already waiting for the owner.`,
  next: "Ask the owner to open Maildust and review or discard waiting drafts, then try again.",
});

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const read = exists
    ? yield* fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeQueued(text)),
        Effect.map((file) => file.drafts),
        Effect.result,
      )
    : null;
  let initialQueued: ReadonlyArray<LocalDraftRequest> = [];
  let writable = true;
  if (read !== null && read._tag === "Success") initialQueued = read.success;
  if (read !== null && read._tag === "Failure") {
    const setAside = `${path}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* fileSystem.rename(path, setAside).pipe(Effect.result);
    if (moved._tag === "Success") {
      yield* Effect.logWarning(
        `Queued drafts could not be read; the file was set aside as ${setAside}.`,
      );
    } else {
      writable = false;
      yield* Effect.logError(
        "Queued drafts could not be read or set aside; new queued drafts will not overwrite it.",
      );
    }
  }

  const queuedDrafts = yield* Ref.make<ReadonlyArray<LocalDraftRequest>>(initialQueued);
  const writes = yield* Semaphore.make(1);
  const liveQueue = yield* Queue.unbounded<LocalDraftRequest>();
  const listeners = yield* Ref.make(0);
  const waiting = new Map<string, Deferred.Deferred<LocalDraftOutcome>>();

  const saveQueued = Effect.fn("LocalDrafts.saveQueued")(
    function* (drafts: ReadonlyArray<LocalDraftRequest>) {
      if (!writable) return yield* notSaved;
      const encoded = yield* encodeQueued({ drafts });
      const temp = `${path}.${NodeCrypto.randomUUID()}.tmp`;
      yield* fileSystem.makeDirectory(directory, { recursive: true }).pipe(
        Effect.andThen(fileSystem.writeFileString(temp, encoded, { mode: OWNER_ONLY })),
        Effect.andThen(fileSystem.rename(temp, path)),
        Effect.tapError(() => fileSystem.remove(temp).pipe(Effect.ignore)),
      );
    },
    Effect.mapError(() => notSaved),
  );

  const enqueueOnDisk = (draft: LocalDraftRequest) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(queuedDrafts);
        if (current.length >= MAX_QUEUED_DRAFTS) return yield* queueFull;
        const next = [...current, draft];
        yield* saveQueued(next);
        yield* Ref.set(queuedDrafts, next);
      }),
    );

  const acknowledgeQueued = (id: string) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(queuedDrafts);
        const next = current.filter((draft) => draft.id !== id);
        if (next.length === current.length) return;
        yield* saveQueued(next).pipe(Effect.ignore);
        yield* Ref.set(queuedDrafts, next);
      }),
    );

  const open = Effect.fn("LocalDrafts.open")(function* (
    request: Omit<LocalDraftRequest, "id" | "openBy" | "queued">,
  ) {
    const id = `d${NodeCrypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = yield* Clock.currentTimeMillis;
    const openBy = DateTime.formatIso(DateTime.makeUnsafe(now + WINDOW_DEADLINE_MILLIS));
    if ((yield* Ref.get(listeners)) > 0) {
      const answer = yield* Deferred.make<LocalDraftOutcome>();
      waiting.set(id, answer);
      yield* Queue.offer(liveQueue, { ...request, id, openBy });
      const outcome = yield* Deferred.await(answer).pipe(
        Effect.timeoutOption(OPEN_TIMEOUT),
        Effect.ensuring(Effect.sync(() => waiting.delete(id))),
      );
      if (Option.isSome(outcome)) return outcome.value;
    }
    const queuedDraft: LocalDraftRequest = { ...request, id, openBy, queued: true };
    yield* enqueueOnDisk(queuedDraft);
    yield* Queue.offer(liveQueue, queuedDraft);
    return "queued" as const;
  });

  const requests = Stream.unwrap(
    Effect.gen(function* () {
      const pending = yield* Ref.get(queuedDrafts);
      const replay = Stream.fromIterable(pending);
      const live = Stream.fromQueue(liveQueue).pipe(
        Stream.filter((request) => request.queued === true || waiting.has(request.id)),
      );
      return Stream.concat(replay, live);
    }),
  ).pipe(
    Stream.onStart(Ref.update(listeners, (count) => count + 1)),
    Stream.ensuring(Ref.update(listeners, (count) => count - 1)),
  );

  const report = (input: LocalDraftReport) =>
    Effect.suspend(() => {
      const answer = waiting.get(input.id);
      if (answer !== undefined) {
        return Deferred.succeed(answer, input.outcome).pipe(Effect.asVoid);
      }
      return acknowledgeQueued(input.id);
    });

  const hasWindow = Effect.map(Ref.get(listeners), (count) => count > 0);

  return LocalDrafts.of({ open, hasWindow, requests, report });
});

export const layer = Layer.effect(LocalDrafts, make).pipe(Layer.provide(NodeServices.layer));
