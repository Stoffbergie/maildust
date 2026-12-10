import type {
  EngineStatus,
  MailControllerUnavailableError,
  MailMemoryReclaimResult,
} from "@maildust/contracts";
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
     * Starts Mail in the background with no Dock icon when it is not running; a running quiet Mail
     * has its viewer windows closed and background QoS applied. Never shows or activates Mail.
     */
    readonly ensureMailRunning: Effect.Effect<void, MailControllerUnavailableError>;
    /** Brings Mail back as a normal app, in front, with its Dock icon and window. */
    readonly showMail: Effect.Effect<void, MailControllerUnavailableError>;
    /**
     * Puts a Mail running as a normal app back in the background with no Dock icon, by quitting it
     * and starting it again quietly. Only the person's Show Apple Mail toggle calls it.
     */
    readonly hideMail: Effect.Effect<void, MailControllerUnavailableError>;
    /**
     * Restarts Mail quietly in the background with no Dock icon, reclaiming long-lived Mail memory
     * without bringing Mail to the foreground. Only called when the person asks for it.
     */
    readonly restartMail: Effect.Effect<void, MailControllerUnavailableError>;
    /**
     * Event-driven memory reclamation for a quiet background Mail: skips when visible, sending,
     * cooling down, or below threshold; closes viewers first, and restarts only when still bloated.
     */
    readonly reclaimMailMemory: Effect.Effect<MailMemoryReclaimResult>;
    /** Reports whether desktop UI work (compose, pending actions, prompts) blocks Mail recycling. */
    readonly setUiBusy: (busy: boolean) => Effect.Effect<void>;
    /** Asks a running Mail to check every account for new mail now. Never starts or shows Mail. */
    readonly checkMail: Effect.Effect<void, MailControllerUnavailableError>;
  }
>()("@maildust/server/engine/MailEngine") {}
