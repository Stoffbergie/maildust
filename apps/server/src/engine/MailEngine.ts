import type { EngineStatus, MailControllerUnavailableError } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** Watches whether the store is readable and whether Mail runs and syncs, and keeps Mail running. */
export class MailEngine extends Context.Service<
  MailEngine,
  {
    readonly status: Effect.Effect<EngineStatus>;
    /** The current status, then each change. */
    readonly statusChanges: Stream.Stream<EngineStatus>;
    /** Starts Mail in the background when it is not running. Never shows or activates it. */
    readonly ensureMailRunning: Effect.Effect<void, MailControllerUnavailableError>;
  }
>()("@mailbridge/server/engine/MailEngine") {}
