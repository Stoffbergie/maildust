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
    /**
     * Starts Mail in the background with no Dock icon when it is not running, or moves a running
     * Mail out of the Dock when nobody is using it. Never shows or activates it.
     */
    readonly ensureMailRunning: Effect.Effect<void, MailControllerUnavailableError>;
    /** Brings Mail back as a normal app, in front, with its Dock icon and window. */
    readonly showMail: Effect.Effect<void, MailControllerUnavailableError>;
  }
>()("@mailbridge/server/engine/MailEngine") {}
