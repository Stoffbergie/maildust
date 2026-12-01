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

/**
 * What a request to move Mail out of the Dock came to. `fellBack` means Mail was quit but came
 * back with its Dock icon, so trying again would only restart it again.
 */
export type QuietSwap = "notNeeded" | "leftAlone" | "swapped" | "fellBack";

const LAUNCHER_TIMEOUT = "25 seconds";

/**
 * A JavaScript for Automation program that starts an app with no Dock icon, reads whether it is in
 * front and how many of its windows are on screen, and quits it. Run with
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
const QUIT_WAIT_SECONDS = 10;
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
  const quietAvailable = quietOptionAvailable(openConfiguration());
  const app = runningApp(bundleId);
  if (app === null) return { running: false, frontmost: false, windowsOnScreen: 0, quietAvailable: quietAvailable };
  const pid = Number(app.processIdentifier);
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const frontmost = isPresent(front) && Number(front.processIdentifier) === pid;
  return { running: true, frontmost: frontmost, windowsOnScreen: windowsOnScreen(pid), quietAvailable: quietAvailable };
}
function quit(bundleId) {
  const app = runningApp(bundleId);
  if (app === null) return { outcome: "quit" };
  app.terminate;
  for (let waited = 0; waited < QUIT_WAIT_SECONDS; waited += TICK_SECONDS) {
    if (app.terminated) return { outcome: "quit" };
    wait(TICK_SECONDS);
  }
  return { outcome: "stillRunning" };
}
function run(argv) {
  const operation = argv[0];
  const bundleId = argv[1];
  const appPath = argv[2] || "";
  if (operation === "launchQuietly") return JSON.stringify(launchQuietly(bundleId, appPath));
  if (operation === "inspect") return JSON.stringify(inspect(bundleId));
  if (operation === "quit") return JSON.stringify(quit(bundleId));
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
  quietAvailable: Schema.Boolean,
});
const QuitReply = Schema.Struct({ outcome: Schema.Literals(["quit", "stillRunning"]) });

const decodeLaunchReply = Schema.decodeUnknownOption(Schema.fromJsonString(LaunchReply));
const decodeScreenReply = Schema.decodeUnknownOption(Schema.fromJsonString(ScreenReply));
const decodeQuitReply = Schema.decodeUnknownOption(Schema.fromJsonString(QuitReply));

type Operation = "launchQuietly" | "inspect" | "quit";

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

/**
 * Starts the app in the background with no Dock icon, never activated. When the quiet start is
 * not offered, fails, or the launcher cannot run, it is logged and the app is started the old
 * way, `open -g -j`: hidden, with its Dock icon. Answers whether it started quietly.
 */
export const launchInBackground = Effect.fn("quietMail.launchInBackground")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const reply = yield* askLauncher(spawner, "launchQuietly", target, decodeLaunchReply);
  if (Option.isSome(reply) && reply.value.outcome === "quiet") {
    yield* Effect.logInfo("Started Mail in the background with no Dock icon.");
    return true;
  }
  if (Option.isSome(reply) && reply.value.outcome === "regular") {
    yield* Effect.logWarning(
      "Mail put a window on screen while starting quietly; it now runs hidden with its Dock icon.",
    );
    return false;
  }
  if (Option.isSome(reply) && reply.value.outcome === "unavailable") {
    yield* Effect.logInfo("This macOS cannot start Mail without a Dock icon; starting it hidden.");
  } else {
    const detail = Option.isSome(reply) ? reply.value.detail : "no answer";
    yield* Effect.logWarning(`The quiet start of Mail failed (${detail}); starting it hidden.`);
  }
  const state = yield* processState;
  if (state.running) return false;
  yield* openWith(spawner, "launchHidden", openArguments(target, ["-g", "-j"]));
  return false;
});

/**
 * Quits a running app that shows its Dock icon and starts it again with none, only when that
 * cannot interrupt anyone or lose work: it is not in front, it is hidden or has no window on
 * screen, and `countOpenCompose` answers that nothing is being written. Anything it cannot tell
 * leaves the app alone. Never fails and never shows anything.
 */
export const replaceWithQuiet = Effect.fn("quietMail.replaceWithQuiet")(function* (
  spawner: Spawner,
  target: QuietTarget,
  checks: {
    readonly processState: Effect.Effect<MailProcessState>;
    readonly countOpenCompose: Effect.Effect<Option.Option<number>>;
  },
) {
  const state = yield* checks.processState;
  if (!state.running || state.quiet) return "notNeeded" satisfies QuietSwap;
  const screen = yield* askLauncher(spawner, "inspect", target, decodeScreenReply);
  if (Option.isNone(screen) || !screen.value.running) {
    yield* Effect.logInfo("Left Mail in the Dock: could not read its windows.");
    return "leftAlone" satisfies QuietSwap;
  }
  if (!screen.value.quietAvailable) {
    yield* Effect.logInfo("Left Mail in the Dock: this macOS cannot start it without one.");
    return "leftAlone" satisfies QuietSwap;
  }
  if (screen.value.frontmost) {
    yield* Effect.logInfo("Left Mail in the Dock: it is in front.");
    return "leftAlone" satisfies QuietSwap;
  }
  if (!state.hidden && screen.value.windowsOnScreen > 0) {
    yield* Effect.logInfo("Left Mail in the Dock: it has a window on screen.");
    return "leftAlone" satisfies QuietSwap;
  }
  const openCompose = yield* checks.countOpenCompose;
  if (Option.isNone(openCompose) || openCompose.value > 0) {
    yield* Effect.logInfo("Left Mail in the Dock: a message may be being written.");
    return "leftAlone" satisfies QuietSwap;
  }
  const quit = yield* askLauncher(spawner, "quit", target, decodeQuitReply);
  if (Option.isNone(quit) || quit.value.outcome !== "quit") {
    yield* Effect.logWarning("Mail did not quit when asked; leaving it as it is.");
    return "leftAlone" satisfies QuietSwap;
  }
  const startedQuietly = yield* launchInBackground(spawner, target, checks.processState).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not start Mail again after quitting it.", error).pipe(
        Effect.as(false),
      ),
    ),
  );
  if (!startedQuietly) return "fellBack" satisfies QuietSwap;
  return "swapped" satisfies QuietSwap;
});

/**
 * Opens the app as a normal app, in front, with its Dock icon and window. A quietly started app
 * opened this way becomes a normal app again: Launch Services turns it back into a foreground app.
 */
export const showNormally = (spawner: Spawner, target: QuietTarget) =>
  openWith(spawner, "showMail", openArguments(target, []));
