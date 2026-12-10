import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type Spawner = ChildProcessSpawner.ChildProcessSpawner["Service"];

const LISTEN_DURATION_SECONDS = 86_400;
const RESTART_BACKOFF = Duration.seconds(5);
const NOTIFICATION_FLAGS = [
  "+kLSNotifyApplicationLaunch",
  "+kLSNotifyLaunchFinished",
  "+kLSNotifyApplicationDeath",
  "+kLSNotifyApplicationAbnormalDeath",
  "+kLSNotifyApplicationHidden",
  "+kLSNotifyApplicationShown",
  "+kLSNotifyApplicationTypeChanged",
] as const;

function hasTrackedPid(line: string, trackedPid: number | null): boolean {
  if (trackedPid === null || !Number.isInteger(trackedPid) || trackedPid <= 0) return false;
  return new RegExp(`"pid"=${trackedPid}(?![0-9])`).test(line);
}

/**
 * Whether one `lsappinfo listen` output line describes a lifecycle change for `bundleId` or its
 * currently tracked PID.
 */
export function isMailLifecycleNotification(
  line: string,
  bundleId: string,
  trackedPid: number | null,
): boolean {
  if (!line.startsWith("Notification:")) return false;
  const lower = line.toLowerCase();
  const targetBundle = bundleId.toLowerCase();
  if (
    lower.includes(`"cfbundleidentifier"="${targetBundle}"`) ||
    lower.includes(`"bundleidentifierlowercase"="${targetBundle}"`)
  ) {
    return true;
  }
  if (targetBundle === "com.apple.mail" && line.includes('affectedASN="Mail"')) {
    return true;
  }
  return hasTrackedPid(line, trackedPid);
}

/**
 * Spawns one macOS `lsappinfo listen ... wait -duration <seconds>` session in the current scope
 * before returning its filtered notification stream, so callers can run a trigger after the
 * listener is already attached.
 */
export function openMailLifecycleLines(options: {
  readonly spawner: Spawner;
  readonly bundleId: string;
  readonly flags: ReadonlyArray<string>;
  readonly durationSeconds: number;
  readonly getTrackedPid: Effect.Effect<number | null>;
}): Effect.Effect<Stream.Stream<string>, never, Scope.Scope> {
  if (process.platform !== "darwin") return Effect.succeed(Stream.empty);
  return Effect.gen(function* () {
    const command = ChildProcess.make(
      "lsappinfo",
      ["listen", ...options.flags, "wait", "-duration", String(options.durationSeconds)],
      { forceKillAfter: "1 second" },
    );
    const handle = yield* options.spawner.spawn(command);
    yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
    return handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filterEffect((line) =>
        Effect.map(options.getTrackedPid, (pid) =>
          isMailLifecycleNotification(line, options.bundleId, pid),
        ),
      ),
      Stream.catch(() => Stream.empty),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not start Launch Services listener for Mail.", error).pipe(
        Effect.as(Stream.empty),
      ),
    ),
  );
}

/**
 * Streams macOS Launch Services lifecycle notifications for `bundleId` using the built-in
 * `lsappinfo listen` binary (~1.9 MB RSS, 0 idle wakeups). Emits whenever Mail launches, exits,
 * hides, unhides, or changes application type.
 */
export function watchMailLifecycle(
  spawner: Spawner,
  bundleId: string,
  getTrackedPid: Effect.Effect<number | null>,
): Stream.Stream<void> {
  if (process.platform !== "darwin") return Stream.empty;
  const once = Stream.unwrap(
    openMailLifecycleLines({
      spawner,
      bundleId,
      flags: NOTIFICATION_FLAGS,
      durationSeconds: LISTEN_DURATION_SECONDS,
      getTrackedPid,
    }),
  ).pipe(Stream.as(undefined));
  return Stream.repeat(once, Schedule.spaced(RESTART_BACKOFF));
}
