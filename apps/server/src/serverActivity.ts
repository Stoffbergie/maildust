import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/**
 * Tracks live requests and open WebSocket clients so headless helper mode can exit cleanly to
 * zero memory once idle, without interrupting an active wait call or UI session and without
 * adding any timers when idle exit is disabled.
 */
export class ServerActivity extends Context.Service<
  ServerActivity,
  {
    readonly track: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly waitUntilIdle: (idleExitMillis: number) => Effect.Effect<void>;
  }
>()("@maildust/server/serverActivity") {}

interface ActivityState {
  readonly activeCount: number;
  readonly lastActivityAtMillis: number;
  readonly idleGate: Deferred.Deferred<void> | null;
}

const make = Effect.gen(function* () {
  const startedAt = yield* Clock.currentTimeMillis;
  const state = yield* Ref.make<ActivityState>({
    activeCount: 0,
    lastActivityAtMillis: startedAt,
    idleGate: null,
  });

  const begin = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const candidateGate = yield* Deferred.make<void>();
    yield* Ref.update(state, (current) => ({
      activeCount: current.activeCount + 1,
      lastActivityAtMillis: now,
      idleGate: current.idleGate ?? candidateGate,
    }));
  });

  const end = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const gateToRelease = yield* Ref.modify(state, (current) => {
      const nextCount = Math.max(0, current.activeCount - 1);
      if (nextCount === 0) {
        return [
          current.idleGate,
          { activeCount: 0, lastActivityAtMillis: now, idleGate: null },
        ] as const;
      }
      return [
        null,
        { activeCount: nextCount, lastActivityAtMillis: now, idleGate: current.idleGate },
      ] as const;
    });
    if (gateToRelease !== null) {
      yield* Deferred.succeed(gateToRelease, undefined);
    }
  });

  const track = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      begin,
      () => effect,
      () => end,
    );

  const waitUntilIdle = Effect.fn("ServerActivity.waitUntilIdle")(function* (
    idleExitMillis: number,
  ) {
    if (idleExitMillis <= 0) return yield* Effect.never;
    for (;;) {
      const snapshot = yield* Ref.get(state);
      if (snapshot.activeCount > 0 && snapshot.idleGate !== null) {
        yield* Deferred.await(snapshot.idleGate);
        continue;
      }
      const now = yield* Clock.currentTimeMillis;
      const remaining = idleExitMillis - (now - snapshot.lastActivityAtMillis);
      if (remaining <= 0) {
        const confirmed = yield* Ref.get(state);
        if (confirmed.activeCount === 0 && now - confirmed.lastActivityAtMillis >= idleExitMillis) {
          return;
        }
        continue;
      }
      yield* Effect.sleep(Duration.millis(remaining));
    }
  });

  return ServerActivity.of({ track, waitUntilIdle });
});

export const layer = Layer.effect(ServerActivity, make);
