import {
  MailControllerUnavailableError,
  type AccountId,
  type AutomationAccess,
  type MailControllerUnavailableReason,
  type MessageAction,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { ArchiveLookup } from "./scripts/messageActionScripts.ts";
import * as Schema from "effect/Schema";

/** Where a message lives as Mail's scripting sees it: a mailbox path, inside an account or on this Mac. */
export interface ScriptMailbox {
  readonly accountId: AccountId;
  readonly path: ReadonlyArray<string>;
  /** Local mailboxes ("On My Mac") are addressed without an account. */
  readonly isLocal: boolean;
}

/** What a script asks Mail to do, so the recording backend can answer without reading the source. */
export type MailScriptIntent =
  | {
      readonly _tag: "messageAction";
      readonly action: MessageAction["_tag"];
      readonly source: ScriptMailbox;
      readonly messageIds: ReadonlyArray<string>;
      readonly destination: ScriptMailbox | null;
      /** For an archive the store has not listed: the paths to look for before making one. */
      readonly archiveLookup: ArchiveLookup | null;
    }
  | { readonly _tag: "importMailbox"; readonly packagePath: string }
  | { readonly _tag: "closeMailViewers" }
  | { readonly _tag: "keepMailInvisible" }
  | { readonly _tag: "checkForNewMail" }
  | {
      readonly _tag: "redirectAndSend";
      readonly importedPath: ReadonlyArray<string>;
      readonly accountId: AccountId;
      readonly sender: string;
      readonly to: ReadonlyArray<string>;
      readonly cc: ReadonlyArray<string>;
      readonly bcc: ReadonlyArray<string>;
    }
  | { readonly _tag: "deleteImported"; readonly importedPath: ReadonlyArray<string> }
  | {
      readonly _tag: "deleteAutosavedDrafts";
      readonly drafts: ScriptMailbox;
      readonly messageId: string;
    };

/** One AppleScript program for Mail, with a name for logs and the intent it carries out. */
export interface MailScript {
  readonly name: string;
  readonly source: string;
  readonly intent: MailScriptIntent;
}

export const MailScriptFailureReason = Schema.Literals([
  "mailNotRunning",
  "automationDenied",
  "timedOut",
  "scriptFailed",
  "workerFailed",
  "readOnly",
  "skipped",
]);
export type MailScriptFailureReason = typeof MailScriptFailureReason.Type;

export class MailScriptError extends Schema.TaggedError<MailScriptError>()("MailScriptError", {
  script: Schema.String,
  reason: MailScriptFailureReason,
  errorNumber: Schema.NullOr(Schema.Number),
}) {
  override get message(): string {
    const number = this.errorNumber === null ? "" : ` (error ${this.errorNumber})`;
    return `Mail script ${this.script} failed: ${this.reason}${number}`;
  }
}

/** Mail was asked to quit and was still running when the wait ended; it was left as it is. */
export class MailDidNotQuitError extends Schema.TaggedError<MailDidNotQuitError>()(
  "MailDidNotQuitError",
  {},
) {
  override get message(): string {
    return "Mail was asked to quit and did not exit.";
  }
}

/** The process-level facts about Mail, read without sending Mail an Apple event. */
export interface MailProcessState {
  readonly running: boolean;
  readonly hidden: boolean;
  /** Started with no Dock icon: Launch Services lists it as a UI element. */
  readonly quiet: boolean;
  readonly pid: number | null;
}

/**
 * The only way Maildust talks to Apple Mail. Every AppleScript is built in `scripts/` and run
 * here; nothing else in the server may build or run AppleScript.
 */
export class MailScripting extends Context.Service<
  MailScripting,
  {
    /**
     * Runs one script, serialised with every other script, and returns its text result. `when`
     * is checked once the script's turn has come, just before it runs; when it answers false
     * the script does not run and fails as `skipped`.
     */
    readonly run: (
      script: MailScript,
      options?: { readonly timeoutMillis?: number; readonly when?: Effect.Effect<boolean> },
    ) => Effect.Effect<string, MailScriptError>;
    /** Whether Mail runs and is hidden, from Launch Services. Never an Apple event. */
    readonly processState: Effect.Effect<MailProcessState>;
    /**
     * Starts Mail in the background when it is not running, with no Dock icon when macOS offers
     * that and hidden with its Dock icon when it does not, never activated, queued behind every
     * script. Fails unless Mail then runs, not in front and with no window on screen.
     */
    readonly launchHidden: Effect.Effect<void, MailScriptError>;
    /**
     * Before a send: while Mail is hidden or runs with no Dock icon, minimises its viewer windows,
     * deciding and minimising in one queued step so a Mail shown meanwhile is left alone. Returns
     * how many windows it minimised.
     */
    readonly keepMailOutOfSight: (options?: {
      readonly timeoutMillis?: number;
    }) => Effect.Effect<string, MailScriptError>;
    /**
     * Opens Mail as a normal app, in front, with its Dock icon and window, queued behind every
     * script, and fails unless Mail then runs as a normal app.
     */
    readonly showMail: Effect.Effect<void, MailScriptError>;
    /**
     * Puts a Mail running as a normal app back in the background with no Dock icon: quits it the
     * way the Dock's Quit does, waits for it to exit and starts it again quietly, queued behind
     * every script. A quiet or stopped Mail is left as it is. Only the person's Show Apple Mail
     * toggle may call it.
     */
    readonly hideMail: Effect.Effect<void, MailScriptError | MailDidNotQuitError>;
    /**
     * Restarts Mail quietly in the background with no Dock icon, queued behind every script. Only
     * run when the person explicitly asks for it or during idle memory reclamation.
     */
    readonly restartMailQuietly: Effect.Effect<void, MailScriptError | MailDidNotQuitError>;
    /**
     * Closes Mail's viewer windows and applies background QoS while Mail runs quietly out of sight.
     * Best-effort: leaves a visible Mail alone and never fails if automation is unavailable.
     */
    readonly optimizeQuietMail: Effect.Effect<number>;
    /** Restores normal foreground QoS (`taskpolicy -B`) when Mail leaves quiet mode. */
    readonly restoreMailQoS: (pid: number) => Effect.Effect<void>;
    /** Event-driven stream of Launch Services lifecycle changes for Mail (zero polling). */
    readonly watchLifecycle: (getTrackedPid: Effect.Effect<number | null>) => Stream.Stream<void>;
    /** Reads Mail's physical memory footprint in bytes when supported, else null. */
    readonly readFootprintBytes: (pid: number) => Effect.Effect<number | null>;
    /** Fires once whenever the scripting worker retires after an idle period (zero polling). */
    readonly idleEvents: Stream.Stream<void>;
    /** Whether macOS lets Maildust send Mail Apple events, from what scripts saw or a check. */
    readonly automationAccess: Effect.Effect<AutomationAccess>;
    /** True for the read-only backend, which refuses every script and every launch. */
    readonly readOnly: boolean;
  }
>()("@maildust/server/engine/MailScripting") {}

export const AppleScriptErrorNumbers = {
  noSuchObject: -1728,
  invalidIndex: -1719,
  eventNotPermitted: -1743,
  eventWouldRequireUserConsent: -1744,
  eventTimedOut: -1712,
  applicationNotRunning: -600,
  connectionInvalid: -609,
  userCanceled: -128,
} as const;

/** Maps an AppleScript error number to the failure it means for Maildust. */
export function reasonForErrorNumber(errorNumber: number): MailScriptFailureReason {
  switch (errorNumber) {
    case AppleScriptErrorNumbers.eventNotPermitted:
      return "automationDenied";
    case AppleScriptErrorNumbers.applicationNotRunning:
    case AppleScriptErrorNumbers.connectionInvalid:
      return "mailNotRunning";
    case AppleScriptErrorNumbers.eventTimedOut:
      return "timedOut";
    default:
      return "scriptFailed";
  }
}

function controllerReasonFor(reason: MailScriptFailureReason): MailControllerUnavailableReason {
  switch (reason) {
    case "mailNotRunning":
      return "mailNotRunning";
    case "automationDenied":
      return "automationDenied";
    case "timedOut":
      return "timedOut";
    case "scriptFailed":
    case "workerFailed":
    case "skipped":
      return "failed";
    case "readOnly":
      return "readOnly";
  }
}

/** What the read-only backend answers for every script and launch. */
export function readOnlyRefusal(script: string): MailScriptError {
  return new MailScriptError({ script, reason: "readOnly", errorNumber: null });
}

/** The wire error a client sees when a script could not run at all. */
export function toControllerUnavailable(error: MailScriptError): MailControllerUnavailableError {
  return new MailControllerUnavailableError({ reason: controllerReasonFor(error.reason) });
}

/** The wire error a client sees when putting Mail back in the background failed. */
export function hideFailureToControllerUnavailable(
  error: MailScriptError | MailDidNotQuitError,
): MailControllerUnavailableError {
  if (error._tag === "MailDidNotQuitError") {
    return new MailControllerUnavailableError({ reason: "mailDidNotQuit" });
  }
  return toControllerUnavailable(error);
}
