// @effect-diagnostics nodeBuiltinImport:off -- The boot id comes from Node's crypto.
import * as NodeCrypto from "node:crypto";

import type { MailChange, MessageKey } from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as BlockedMail from "../blocking/BlockedMail.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";

const KEPT_CHANGES = 1_000;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

interface Remembered {
  readonly sequence: number;
  /** Changes up to this one were forgotten or lost, so a wait from before it missed them. */
  readonly missedThrough: number;
  readonly changes: ReadonlyArray<{
    readonly sequence: number;
    readonly keys: ReadonlyArray<MessageKey>;
  }>;
}

export interface ChangesSince {
  readonly sequence: number;
  readonly missed: boolean;
  /** Every message key that changed after the asked sequence, oldest first. */
  readonly keys: ReadonlyArray<MessageKey>;
}

/**
 * The store's recent changes, kept so a wait can hear of everything since the last one. Marks
 * carry an id for this run of the server, so a mark from before a restart reads as missed.
 */
export class LocalChanges extends Context.Service<
  LocalChanges,
  {
    readonly boot: string;
    readonly current: Effect.Effect<number>;
    readonly since: (sequence: number) => Effect.Effect<ChangesSince>;
    /** Completes once something after this sequence changed. */
    readonly after: (sequence: number) => Effect.Effect<void>;
  }
>()("@maildust/server/localAccess/LocalChanges") {}

function bootId(): string {
  const bytes = NodeCrypto.randomBytes(6);
  return [...bytes].map((byte) => BASE32.charAt(byte % BASE32.length)).join("");
}

function remember(state: Remembered, change: MailChange): Remembered {
  if (change._tag === "synced") return state;
  const sequence = state.sequence + 1;
  if (change._tag === "resync") return { ...state, sequence, missedThrough: sequence };
  if (change.messageKeys.length === 0) return state;
  const changes = [...state.changes, { sequence, keys: change.messageKeys }];
  const dropped = changes.length - KEPT_CHANGES;
  if (dropped <= 0) return { ...state, sequence, changes };
  const forgotten = changes[dropped - 1]?.sequence ?? state.missedThrough;
  return {
    sequence,
    missedThrough: Math.max(state.missedThrough, forgotten),
    changes: changes.slice(dropped),
  };
}

const make = Effect.gen(function* () {
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const blockedMail = yield* BlockedMail.BlockedMail;
  const state = yield* SubscriptionRef.make<Remembered>({
    sequence: 0,
    missedThrough: 0,
    changes: [],
  });

  yield* Stream.merge(watcher.changes, blockedMail.invalidations).pipe(
    Stream.runForEach((change) =>
      SubscriptionRef.update(state, (current) => remember(current, change)),
    ),
    Effect.forkScoped,
  );

  return LocalChanges.of({
    boot: bootId(),
    current: SubscriptionRef.get(state).pipe(Effect.map((current) => current.sequence)),
    since: Effect.fn("LocalChanges.since")(function* (sequence: number) {
      const current = yield* SubscriptionRef.get(state);
      return {
        sequence: current.sequence,
        missed: sequence > current.sequence || sequence < current.missedThrough,
        keys: current.changes
          .filter((change) => change.sequence > sequence)
          .flatMap((change) => change.keys),
      };
    }),
    after: Effect.fn("LocalChanges.after")(function* (sequence: number) {
      yield* SubscriptionRef.changes(state).pipe(
        Stream.filter((current) => current.sequence > sequence),
        Stream.take(1),
        Stream.runDrain,
      );
    }),
  });
});

export const layer = Layer.effect(LocalChanges, make);
