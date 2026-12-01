import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { MailScriptError, type MailProcessState } from "./MailScripting.ts";

type Spawner = ChildProcessSpawner.ChildProcessSpawner["Service"];

/** The app kept in the background: Apple Mail, or a stand-in at a path during development. */
export interface QuietTarget {
  readonly bundleId: string;
  readonly appPath: string | null;
}

export const MAIL_TARGET: QuietTarget = { bundleId: "com.apple.mail", appPath: null };

const LAUNCHER_TIMEOUT = "25 seconds";
const SHOW_POLL_INTERVAL = "100 millis";
const SHOW_POLL_ATTEMPTS = 50;

/**
 * A JavaScript for Automation program that starts an app with no Dock icon, hides a running app
 * for its first seconds, and reads whether it is in front and how many of its windows are on
 * screen. Run with
 * `<operation> <bundle id> [<app path>]`; prints one line of JSON.
 *
 * The quiet start relies on `_kLSOpenOptionUIElementLaunchKey`, an undocumented Launch Services
 * option passed through `NSWorkspaceOpenConfiguration`'s private `_additionalLSOpenOptions`, which
 * starts the app as an accessory. When this macOS has no such option it answers `unavailable` and
 * starts nothing. An accessory app cannot be hidden from outside, so if a window comes on screen
 * in the first seconds the app is opened again normally and hidden, which leaves it as before:
 * hidden, with its Dock icon.
 */
const QUIET_LAUNCHER_SOURCE = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.bindFunction("dlsym", ["unsigned long", ["unsigned long", "char *"]]);
const RTLD_DEFAULT = -2;
const UI_ELEMENT_LAUNCH_KEY = "_kLSOpenOptionUIElementLaunchKey";
const SET_OPEN_OPTIONS_SELECTOR = "_setAdditionalLSOpenOptions:";
const OPEN_WAIT_SECONDS = 10;
const WINDOW_WATCH_SECONDS = 4;
const TICK_SECONDS = 0.1;
function wait(seconds) {
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(seconds));
}
function isPresent(value) {
  return value !== undefined && value !== null && !value.isNil();
}
function runningApp(bundleId) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId);
  if (Number(apps.count) === 0) return null;
  return apps.objectAtIndex(0);
}
function windowsOnScreen(pid) {
  const options = $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements;
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(options, 0))) || [];
  const ownWindows = windows.filter(function (window) {
    return window.kCGWindowOwnerPID === pid && window.kCGWindowLayer === 0 && window.kCGWindowAlpha > 0;
  });
  return ownWindows.length;
}
function applicationUrl(bundleId, appPath) {
  if (appPath !== "") return $.NSURL.fileURLWithPath(appPath);
  return $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(bundleId);
}
function openConfiguration() {
  const configuration = $.NSWorkspaceOpenConfiguration.configuration;
  configuration.activates = false;
  configuration.hides = true;
  configuration.addsToRecentItems = false;
  configuration.promptsUserIfNeeded = false;
  return configuration;
}
function quietOptionAvailable(configuration) {
  if (!configuration.respondsToSelector(SET_OPEN_OPTIONS_SELECTOR)) return false;
  return Number($.dlsym(RTLD_DEFAULT, UI_ELEMENT_LAUNCH_KEY)) !== 0;
}
function openApp(appUrl, configuration) {
  const result = { finished: false, app: null, detail: "" };
  $.NSWorkspace.sharedWorkspace.openApplicationAtURLConfigurationCompletionHandler(appUrl, configuration, function (app, error) {
    if (isPresent(error)) result.detail = error.localizedDescription.js;
    if (isPresent(app)) result.app = app;
    result.finished = true;
  });
  for (let waited = 0; waited < OPEN_WAIT_SECONDS && !result.finished; waited += TICK_SECONDS) {
    wait(TICK_SECONDS);
  }
  return result;
}
function keepWindowsOffScreen(app, appUrl) {
  const pid = Number(app.processIdentifier);
  let reopenedNormally = false;
  for (let watched = 0; watched < WINDOW_WATCH_SECONDS; watched += TICK_SECONDS) {
    if (windowsOnScreen(pid) > 0) {
      const hid = app.hide;
      if (!hid && !reopenedNormally) {
        openApp(appUrl, openConfiguration());
        reopenedNormally = true;
      }
    }
    wait(TICK_SECONDS);
  }
  return reopenedNormally;
}
function launchQuietly(bundleId, appPath) {
  const appUrl = applicationUrl(bundleId, appPath);
  if (!isPresent(appUrl)) return { outcome: "failed", detail: "not installed" };
  const configuration = openConfiguration();
  if (!quietOptionAvailable(configuration)) return { outcome: "unavailable", detail: "" };
  const launchOptions = $.NSMutableDictionary.dictionary;
  launchOptions.setObjectForKey($.NSNumber.numberWithBool(true), UI_ELEMENT_LAUNCH_KEY);
  configuration.setValueForKey(launchOptions, "_additionalLSOpenOptions");
  const opened = openApp(appUrl, configuration);
  if (opened.app === null) return { outcome: "failed", detail: opened.detail };
  if (keepWindowsOffScreen(opened.app, appUrl)) return { outcome: "regular", detail: "" };
  return { outcome: "quiet", detail: "" };
}
function inspect(bundleId) {
  const app = runningApp(bundleId);
  if (app === null) return { running: false, frontmost: false, windowsOnScreen: 0 };
  const pid = Number(app.processIdentifier);
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const frontmost = isPresent(front) && Number(front.processIdentifier) === pid;
  return { running: true, frontmost: frontmost, windowsOnScreen: windowsOnScreen(pid) };
}
function hideWhileStarting(bundleId) {
  const app = runningApp(bundleId);
  if (app === null) return inspect(bundleId);
  const pid = Number(app.processIdentifier);
  for (let watched = 0; watched < WINDOW_WATCH_SECONDS; watched += TICK_SECONDS) {
    if (!app.hidden || windowsOnScreen(pid) > 0) app.hide;
    wait(TICK_SECONDS);
  }
  return inspect(bundleId);
}
function run(argv) {
  const operation = argv[0];
  const bundleId = argv[1];
  const appPath = argv[2] || "";
  if (operation === "launchQuietly") return JSON.stringify(launchQuietly(bundleId, appPath));
  if (operation === "inspect") return JSON.stringify(inspect(bundleId));
  if (operation === "hideWhileStarting") return JSON.stringify(hideWhileStarting(bundleId));
  return "";
}
`;

const LaunchReply = Schema.Struct({
  outcome: Schema.Literals(["quiet", "regular", "unavailable", "failed"]),
  detail: Schema.String,
});
const ScreenReply = Schema.Struct({
  running: Schema.Boolean,
  frontmost: Schema.Boolean,
  windowsOnScreen: Schema.Number,
});

const decodeLaunchReply = Schema.decodeUnknownOption(Schema.fromJsonString(LaunchReply));
const decodeScreenReply = Schema.decodeUnknownOption(Schema.fromJsonString(ScreenReply));

type Operation = "launchQuietly" | "inspect" | "hideWhileStarting";

function quietLauncherCommand(operation: Operation, target: QuietTarget) {
  return ChildProcess.make("osascript", [
    "-l",
    "JavaScript",
    "-e",
    QUIET_LAUNCHER_SOURCE,
    operation,
    target.bundleId,
    target.appPath ?? "",
  ]);
}

/** One launcher operation as a line of text, for the recording backend to record. */
export function quietLauncherCommandText(operation: Operation, target: QuietTarget): string {
  return `osascript -l JavaScript -e <quiet launcher> ${operation} ${target.bundleId}`;
}

const askLauncher = <A>(
  spawner: Spawner,
  operation: Operation,
  target: QuietTarget,
  decode: (output: string) => Option.Option<A>,
) =>
  spawner.string(quietLauncherCommand(operation, target)).pipe(
    Effect.timeout(LAUNCHER_TIMEOUT),
    Effect.map((output) => decode(output.trim())),
    Effect.catch((error) =>
      Effect.logWarning(`The quiet Mail launcher could not run ${operation}.`, error).pipe(
        Effect.as(Option.none<A>()),
      ),
    ),
  );

function launchFailure(script: string, exitCode: number | null) {
  return new MailScriptError({ script, reason: "mailNotRunning", errorNumber: exitCode });
}

const openWith = (spawner: Spawner, script: string, args: ReadonlyArray<string>) =>
  spawner.exitCode(ChildProcess.make("open", args)).pipe(
    Effect.mapError(() => launchFailure(script, null)),
    Effect.flatMap((exitCode) => {
      if (exitCode === 0) return Effect.void;
      return Effect.fail(launchFailure(script, exitCode));
    }),
  );

function openArguments(target: QuietTarget, flags: ReadonlyArray<string>) {
  if (target.appPath === null) return [...flags, "-b", target.bundleId];
  return [...flags, target.appPath];
}

/** How the app came up, read back from Launch Services and the window list. */
interface StartedState {
  readonly running: boolean;
  readonly quiet: boolean;
  readonly hidden: boolean;
  readonly windowsOnScreen: number | null;
}

const readStartedState = Effect.fn("quietMail.readStartedState")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const state = yield* processState;
  if (!state.running) {
    const stopped: StartedState = {
      running: false,
      quiet: false,
      hidden: false,
      windowsOnScreen: null,
    };
    return stopped;
  }
  const screen = yield* askLauncher(spawner, "inspect", target, decodeScreenReply);
  const windowsOnScreen = Option.isSome(screen) ? screen.value.windowsOnScreen : null;
  const started: StartedState = {
    running: true,
    quiet: state.quiet,
    hidden: state.hidden,
    windowsOnScreen,
  };
  return started;
});

function describeStart(state: StartedState): string {
  if (!state.running) return "not running";
  const dock = state.quiet ? "no Dock icon" : "its Dock icon";
  const visibility = state.hidden ? "hidden" : "not hidden";
  const windows =
    state.windowsOnScreen === null
      ? "windows unknown"
      : `${state.windowsOnScreen} window(s) on screen`;
  return `running with ${dock}, ${visibility}, ${windows}`;
}

/**
 * Starts the app in the background with no Dock icon, never activated, and reads back what
 * happened. When the quiet start is not offered, fails, cannot run, gives a bad reply, or leaves a
 * window on screen, the start is completed the old way, `open -g -j`, and the instance is hidden,
 * which leaves it hidden with its Dock icon: `-j` hides only an app it launches, and opening one
 * that already runs makes it a normal app that shows its window. Every outcome is logged. Fails
 * only when `open` fails too.
 */
export const launchInBackground = Effect.fn("quietMail.launchInBackground")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const reply = yield* askLauncher(spawner, "launchQuietly", target, decodeLaunchReply);
  const outcome = Option.isSome(reply) ? reply.value.outcome : "noAnswer";
  if (outcome === "quiet" || outcome === "regular") {
    const started = yield* readStartedState(spawner, target, processState);
    if (started.running && started.windowsOnScreen === 0) {
      yield* Effect.logInfo(`Started Mail in the background: ${describeStart(started)}.`);
      return;
    }
    yield* Effect.logWarning(
      `The quiet start left Mail ${describeStart(started)}; completing the start hidden.`,
    );
  } else if (outcome === "unavailable") {
    yield* Effect.logInfo("This macOS cannot start Mail without a Dock icon; starting it hidden.");
  } else {
    const detail = Option.isSome(reply) ? reply.value.detail : "no answer";
    yield* Effect.logWarning(`The quiet start of Mail failed (${detail}); starting it hidden.`);
  }
  yield* openWith(spawner, "launchHidden", openArguments(target, ["-g", "-j"]));
  yield* askLauncher(spawner, "hideWhileStarting", target, decodeScreenReply);
  const finished = yield* readStartedState(spawner, target, processState);
  const outOfSight = finished.running && finished.hidden && finished.windowsOnScreen === 0;
  if (outOfSight) {
    yield* Effect.logInfo(`Started Mail the old way: ${describeStart(finished)}.`);
    return;
  }
  yield* Effect.logWarning(`Started Mail the old way, but it is ${describeStart(finished)}.`);
});

/**
 * Opens the app as a normal app, in front, with its Dock icon and window, and reads back what
 * happened. A quietly started app opened this way becomes a normal app again: Launch Services
 * turns it back into a foreground app. Fails when it is not running as a normal app afterwards.
 */
export const showNormally = Effect.fn("quietMail.showNormally")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  yield* openWith(spawner, "showMail", openArguments(target, []));
  let state = yield* processState;
  for (let attempt = 0; attempt < SHOW_POLL_ATTEMPTS; attempt += 1) {
    if (state.running && !state.quiet) break;
    yield* Effect.sleep(SHOW_POLL_INTERVAL);
    state = yield* processState;
  }
  if (!state.running) return yield* launchFailure("showMail", null);
  if (state.quiet) {
    return yield* new MailScriptError({
      script: "showMail",
      reason: "scriptFailed",
      errorNumber: null,
    });
  }
  const screen = yield* askLauncher(spawner, "inspect", target, decodeScreenReply);
  if (Option.isNone(screen)) {
    yield* Effect.logInfo("Showed Mail as a normal app; its windows could not be read.");
    return;
  }
  yield* Effect.logInfo(
    `Showed Mail as a normal app: in front ${screen.value.frontmost}, ${screen.value.windowsOnScreen} window(s) on screen.`,
  );
});
