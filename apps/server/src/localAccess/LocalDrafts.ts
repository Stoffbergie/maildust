import {
  LocalAccessError,
  type LocalDraftOutcome,
  type LocalDraftReport,
  type LocalDraftRequest,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

const OPEN_TIMEOUT = Duration.seconds(10);
const WINDOW_DEADLINE_MILLIS = 8_000;

/**
 * Drafts local connections ask the app to open. The app's window listens for them and reports
 * back what it did; with no window listening, or none answering in time, nothing opens.
 */
export class LocalDrafts extends Context.Service<
  LocalDrafts,
  {
    readonly open: (
      request: Omit<LocalDraftRequest, "id" | "openBy">,
    ) => Effect.Effect<LocalDraftOutcome, LocalAccessError>;
    /** Whether at least one Maildust desktop window is listening for draft requests. */
    readonly hasWindow: Effect.Effect<boolean>;
    /** The requests still waiting for a window, for as long as one listens. */
    readonly requests: Stream.Stream<LocalDraftRequest>;
    readonly report: (report: LocalDraftReport) => Effect.Effect<void>;
  }
>()("@maildust/server/localAccess/LocalDrafts") {}

const noWindow = new LocalAccessError({
  code: "unavailable",
  detail: "Maildust's window is not open, so nothing was opened.",
  next: "Ask the owner to open the Maildust window, then try again.",
});

const notConfirmed = new LocalAccessError({
  code: "unavailable",
  detail: "Maildust's window did not confirm the draft in time.",
  next: "Ask the owner whether it opened before trying again.",
});

const make = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<LocalDraftRequest>();
  const listeners = yield* Ref.make(0);
  const serial = yield* Ref.make(0);
  const waiting = new Map<string, Deferred.Deferred<LocalDraftOutcome>>();

  const open = Effect.fn("LocalDrafts.open")(function* (
    request: Omit<LocalDraftRequest, "id" | "openBy">,
  ) {
    if ((yield* Ref.get(listeners)) === 0) return yield* noWindow;
    const id = `d${yield* Ref.updateAndGet(serial, (current) => current + 1)}`;
    const now = yield* Clock.currentTimeMillis;
    const openBy = DateTime.formatIso(DateTime.makeUnsafe(now + WINDOW_DEADLINE_MILLIS));
    const answer = yield* Deferred.make<LocalDraftOutcome>();
    waiting.set(id, answer);
    yield* Queue.offer(queue, { ...request, id, openBy });
    const outcome = yield* Deferred.await(answer).pipe(
      Effect.timeoutOption(OPEN_TIMEOUT),
      Effect.ensuring(Effect.sync(() => waiting.delete(id))),
    );
    if (Option.isNone(outcome)) return yield* notConfirmed;
    return outcome.value;
  });

  const requests = Stream.fromQueue(queue).pipe(
    Stream.filter((request) => waiting.has(request.id)),
    Stream.onStart(Ref.update(listeners, (count) => count + 1)),
    Stream.ensuring(Ref.update(listeners, (count) => count - 1)),
  );

  const report = (input: LocalDraftReport) =>
    Effect.suspend(() => {
      const answer = waiting.get(input.id);
      if (answer === undefined) return Effect.void;
      return Deferred.succeed(answer, input.outcome).pipe(Effect.asVoid);
    });

  const hasWindow = Effect.map(Ref.get(listeners), (count) => count > 0);

  return LocalDrafts.of({ open, hasWindow, requests, report });
});

export const layer = Layer.effect(LocalDrafts, make);
