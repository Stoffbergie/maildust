import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/**
 * Tracks active sends from submission through delivery confirmation and autosaved draft cleanup,
 * so background Mail memory recycling never interrupts an in-flight send.
 */
export class SendActivity extends Context.Service<
  SendActivity,
  {
    readonly around: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly activeCount: Effect.Effect<number>;
  }
>()("@maildust/server/send/SendActivity") {}

const make = Effect.gen(function* () {
  const count = yield* Ref.make(0);

  const around = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Ref.update(count, (current) => current + 1),
      () => effect,
      () => Ref.update(count, (current) => Math.max(0, current - 1)),
    );

  return SendActivity.of({
    around,
    activeCount: Ref.get(count),
  });
});

export const layer = Layer.effect(SendActivity, make);
