import type { MailboxId, MailChange, MessageId, MessageKey } from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { type FakeMailState, makeArrival, makeFakeSeed } from "./fakeSeed.ts";

/** What one mutation of the fake mailbox touched, reported on the change stream. */
export interface FakeChange {
  readonly accountsChanged?: boolean;
  readonly mailboxIds?: ReadonlyArray<MailboxId>;
  readonly messageIds?: ReadonlyArray<MessageId>;
  readonly removedMessageIds?: ReadonlyArray<MessageId>;
  readonly messageKeys?: ReadonlyArray<MessageKey>;
}

/**
 * The in-memory mailbox every fake adapter shares, so a fake action shows up in fake reads and on
 * the fake change stream. Never touches Apple Mail.
 */
export class FakeMailData extends Context.Service<
  FakeMailData,
  {
    readonly read: Effect.Effect<FakeMailState>;
    readonly modify: <A>(
      mutate: (state: FakeMailState) => readonly [A, FakeMailState, FakeChange | undefined],
    ) => Effect.Effect<A>;
    readonly changes: Stream.Stream<MailChange>;
  }
>()("@mailbridge/server/fake/FakeMailData") {}

function unique<A>(values: ReadonlyArray<A> | undefined): ReadonlyArray<A> {
  return [...new Set(values ?? [])];
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const state = yield* Ref.make(makeFakeSeed(yield* Clock.currentTimeMillis));
  const sequence = yield* Ref.make(0);
  const writes = yield* Semaphore.make(1);
  const published = yield* PubSub.unbounded<MailChange>();

  const modify = <A>(
    mutate: (current: FakeMailState) => readonly [A, FakeMailState, FakeChange | undefined],
  ) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const [result, next, change] = mutate(yield* Ref.get(state));
        yield* Ref.set(state, next);
        if (change !== undefined) {
          const nextSequence = yield* Ref.updateAndGet(sequence, (value) => value + 1);
          yield* PubSub.publish(published, {
            _tag: "changed",
            sequence: nextSequence,
            accountsChanged: change.accountsChanged ?? false,
            mailboxIds: unique(change.mailboxIds),
            messageIds: unique(change.messageIds),
            removedMessageIds: unique(change.removedMessageIds),
            messageKeys: unique(change.messageKeys),
          });
        }
        return result;
      }),
    );

  const changes = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(published);
      const synced: MailChange = { _tag: "synced", sequence: yield* Ref.get(sequence) };
      return Stream.concat(Stream.make(synced), Stream.fromSubscription(subscription));
    }),
  );

  if (Duration.toMillis(config.fakeArrivalInterval) > 0) {
    const deliverArrival = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* modify((current) => {
        const replies = config.fakeArrivalConversations;
        const replyTo = replies[current.nextRowId % Math.max(1, replies.length)] ?? null;
        const datedAt = now - Duration.toMillis(config.fakeArrivalAge);
        const [message, next] = makeArrival(current, datedAt, replyTo);
        return [
          undefined,
          next,
          {
            mailboxIds: [message.summary.mailboxId],
            messageIds: [message.summary.id],
            messageKeys: [message.summary.key],
          },
        ] as const;
      });
    });
    yield* Effect.sleep(config.fakeArrivalInterval).pipe(
      Effect.andThen(deliverArrival),
      Effect.forever,
      Effect.forkScoped,
    );
  }

  return FakeMailData.of({ read: Ref.get(state), modify, changes });
});

export const layer = Layer.effect(FakeMailData, make);
