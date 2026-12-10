import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { MailDidNotQuitError, MailScriptError, type MailProcessState } from "./MailScripting.ts";
import { openMailLifecycleLines } from "./mailProcessWatcher.ts";

type Spawner = ChildProcessSpawner.ChildProcessSpawner["Service"];

/** The app kept in the background: Apple Mail, or a stand-in at a path during development. */
export interface QuietTarget {
  readonly bundleId: string;
  readonly appPath: string | null;
}

export const MAIL_TARGET: QuietTarget = { bundleId: "com.apple.mail", appPath: null };

const LAUNCHER_TIMEOUT = "25 seconds";
const LAUNCHER_KILL_AFTER = "2 seconds";
const SHOW_WAIT_SECONDS = 5;
const QUIT_WAIT_SECONDS = 10;
const TASKPOLICY_TIMEOUT = "3 seconds";

/**
 * A JavaScript for Automation program that starts an app in the background and reports how it
 * came up, reports how a running app looks, or asks a running app to quit the way the Dock's Quit
 * does. Run with `<operation> <bundle id> [<app path>]`; prints one line of JSON.
 *
 * `start` asks for a quiet start through `_kLSOpenOptionUIElementLaunchKey`, an undocumented
 * Launch Services option passed through `NSWorkspaceOpenConfiguration`'s private
 * `_additionalLSOpenOptions`, which starts the app as an accessory with no Dock icon, and passes
 * `-ApplePersistenceIgnoreState YES` so Mail does not restore stale viewer windows. After the open
 * completes, it performs a single one-shot on-screen window check rather than polling
 * `CGWindowListCopyWindowInfo`.
 */
const QUIET_LAUNCHER_SOURCE = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.bindFunction("dlsym", ["unsigned long", ["unsigned long", "char *"]]);
const RTLD_DEFAULT = -2;
const UI_ELEMENT_LAUNCH_KEY = "_kLSOpenOptionUIElementLaunchKey";
const SET_OPEN_OPTIONS_SELECTOR = "_setAdditionalLSOpenOptions:";
const OPEN_WAIT_SECONDS = 10;
const OPEN_SLICE_SECONDS = 0.05;
function pump(seconds) {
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
function observe(app) {
  if (app === null || app.terminated) {
    return { running: false, pid: 0, frontmost: false, hidden: false, windowsOnScreen: 0 };
  }
  const pid = Number(app.processIdentifier);
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const frontmost = isPresent(front) && Number(front.processIdentifier) === pid;
  return { running: true, pid: pid, frontmost: frontmost, hidden: Boolean(app.hidden), windowsOnScreen: windowsOnScreen(pid) };
}
function applicationUrl(bundleId, appPath) {
  if (appPath !== "") return $.NSURL.fileURLWithPath(appPath);
  return $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(bundleId);
}
function hiddenOpenConfiguration() {
  const configuration = $.NSWorkspaceOpenConfiguration.configuration;
  configuration.activates = false;
  configuration.hides = true;
  configuration.addsToRecentItems = false;
  configuration.promptsUserIfNeeded = false;
  configuration.arguments = ["-ApplePersistenceIgnoreState", "YES"];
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
  const deadline = Date.now() + OPEN_WAIT_SECONDS * 1000;
  while (!result.finished && Date.now() < deadline) {
    pump(OPEN_SLICE_SECONDS);
  }
  return result;
}
function ensureOffScreenOnce(app, appUrl) {
  const pid = Number(app.processIdentifier);
  if (app.terminated || windowsOnScreen(pid) === 0) return false;
  if (Boolean(app.hide)) return false;
  openApp(appUrl, hiddenOpenConfiguration());
  return true;
}
function start(bundleId, appPath) {
  const appUrl = applicationUrl(bundleId, appPath);
  if (!isPresent(appUrl)) return { started: "none", quietOffered: false, detail: "not installed", seen: observe(null) };
  const configuration = hiddenOpenConfiguration();
  const quietOffered = quietOptionAvailable(configuration);
  let started = "hidden";
  let detail = "";
  let app = null;
  if (quietOffered) {
    const launchOptions = $.NSMutableDictionary.dictionary;
    launchOptions.setObjectForKey($.NSNumber.numberWithBool(true), UI_ELEMENT_LAUNCH_KEY);
    configuration.setValueForKey(launchOptions, "_additionalLSOpenOptions");
    const opened = openApp(appUrl, configuration);
    app = opened.app !== null ? opened.app : runningApp(bundleId);
    detail = opened.detail;
    started = "quiet";
  }
  if (app === null && (!quietOffered || detail !== "")) {
    const opened = openApp(appUrl, hiddenOpenConfiguration());
    app = opened.app !== null ? opened.app : runningApp(bundleId);
    detail = opened.detail;
    started = "hidden";
  }
  if (app === null) return { started: "none", quietOffered: quietOffered, detail: detail, seen: observe(null) };
  if (ensureOffScreenOnce(app, appUrl)) started = "hidden";
  return { started: started, quietOffered: quietOffered, detail: detail, seen: observe(app) };
}
function askToQuit(bundleId) {
  const app = runningApp(bundleId);
  if (app === null) return { running: false, asked: false };
  return { running: true, asked: Boolean(app.terminate) };
}
function run(argv) {
  const operation = argv[0];
  const bundleId = argv[1];
  const appPath = argv[2] || "";
  if (operation === "start") return JSON.stringify(start(bundleId, appPath));
  if (operation === "inspect") return JSON.stringify(observe(runningApp(bundleId)));
  if (operation === "quit") return JSON.stringify(askToQuit(bundleId));
  return "";
}
`;

const Seen = Schema.Struct({
  running: Schema.Boolean,
  pid: Schema.Number,
  frontmost: Schema.Boolean,
  hidden: Schema.Boolean,
  windowsOnScreen: Schema.Number,
});
type Seen = typeof Seen.Type;

const StartReply = Schema.Struct({
  started: Schema.Literals(["quiet", "hidden", "none"]),
  quietOffered: Schema.Boolean,
  detail: Schema.String,
  seen: Seen,
});

const QuitReply = Schema.Struct({
  running: Schema.Boolean,
  asked: Schema.Boolean,
});

const decodeStartReply = Schema.decodeUnknownOption(Schema.fromJsonString(StartReply));
const decodeSeen = Schema.decodeUnknownOption(Schema.fromJsonString(Seen));
const decodeQuitReply = Schema.decodeUnknownOption(Schema.fromJsonString(QuitReply));

type Operation = "start" | "inspect" | "quit";

function quietLauncherCommand(operation: Operation, target: QuietTarget) {
  return ChildProcess.make(
    "osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      QUIET_LAUNCHER_SOURCE,
      operation,
      target.bundleId,
      target.appPath ?? "",
    ],
    { forceKillAfter: LAUNCHER_KILL_AFTER },
  );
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

function startFailure(script: string, reason: MailScriptError["reason"], exitCode: number | null) {
  return new MailScriptError({ script, reason, errorNumber: exitCode });
}

const openWith = (spawner: Spawner, script: string, args: ReadonlyArray<string>) =>
  spawner.exitCode(ChildProcess.make("open", args)).pipe(
    Effect.mapError(() => startFailure(script, "mailNotRunning", null)),
    Effect.flatMap((exitCode) => {
      if (exitCode === 0) return Effect.void;
      return Effect.fail(startFailure(script, "mailNotRunning", exitCode));
    }),
  );

function openArguments(target: QuietTarget, flags: ReadonlyArray<string>) {
  if (target.appPath === null) return [...flags, "-b", target.bundleId];
  return [...flags, target.appPath];
}

function describeSeen(seen: Seen, quiet: boolean): string {
  if (!seen.running) return "not running";
  const dock = quiet ? "no Dock icon" : "its Dock icon";
  const visibility = seen.hidden ? "hidden" : "not hidden";
  const front = seen.frontmost ? "in front" : "not in front";
  return `running with ${dock}, ${visibility}, ${front}, ${seen.windowsOnScreen} window(s) on screen`;
}

/** Sets Apple silicon QoS (`taskpolicy -b` background / `-B` normal) on a Mail process. */
export const setMailQoS = Effect.fn("quietMail.setMailQoS")(function* (
  spawner: Spawner,
  pid: number,
  mode: "background" | "normal",
) {
  if (pid <= 0) return;
  const flag = mode === "background" ? "-b" : "-B";
  const exitCode = yield* spawner
    .exitCode(ChildProcess.make("taskpolicy", [flag, "-p", String(pid)]))
    .pipe(
      Effect.timeout(TASKPOLICY_TIMEOUT),
      Effect.orElseSucceed(() => -1),
    );
  if (exitCode === 0) {
    yield* Effect.logDebug(`Applied ${mode} QoS (taskpolicy ${flag}) to pid ${pid}.`);
  }
});

/**
 * Starts the app in the background, with no Dock icon when macOS offers that and hidden with its
 * Dock icon when it does not, never activated. Succeeds only when the last look at the app finds
 * it running, not in front and with no window on screen; anything else fails, and is logged.
 * When the launcher cannot run or answers nonsense, the app is started with `open -g -j` unless
 * it is already running, then looked at. Callers make sure the app is not running before.
 */
export const startInBackground = Effect.fn("quietMail.startInBackground")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const reply = yield* askLauncher(spawner, "start", target, decodeStartReply);
  let seen: Option.Option<Seen>;
  if (Option.isSome(reply)) {
    if (!reply.value.quietOffered) {
      yield* Effect.logInfo("This macOS cannot start Mail without a Dock icon; started it hidden.");
    }
    if (reply.value.detail !== "") {
      yield* Effect.logWarning(`Starting Mail reported: ${reply.value.detail}`);
    }
    seen = Option.some(reply.value.seen);
  } else {
    yield* Effect.logWarning("The quiet Mail launcher gave no answer; starting Mail hidden.");
    const state = yield* processState;
    if (!state.running)
      yield* openWith(spawner, "launchHidden", openArguments(target, ["-g", "-j"]));
    seen = yield* askLauncher(spawner, "inspect", target, decodeSeen);
  }
  if (Option.isNone(seen)) {
    yield* Effect.logWarning("Could not see how Mail came up after starting it.");
    return yield* startFailure("launchHidden", "scriptFailed", null);
  }
  const latestState = yield* processState;
  const quiet = latestState.quiet;
  const description = describeSeen(seen.value, quiet);
  if (!seen.value.running) {
    yield* Effect.logWarning(`Starting Mail failed: it is ${description}.`);
    return yield* startFailure("launchHidden", "mailNotRunning", null);
  }
  if (seen.value.frontmost || seen.value.windowsOnScreen > 0) {
    yield* Effect.logWarning(`Started Mail, but it is ${description}.`);
    return yield* startFailure("launchHidden", "scriptFailed", null);
  }
  if (quiet) {
    const pid = latestState.pid ?? seen.value.pid;
    yield* setMailQoS(spawner, pid, "background");
  }
  yield* Effect.logInfo(`Started Mail in the background: ${description}.`);
});

const waitForProcessTransition = <E>(options: {
  readonly spawner: Spawner;
  readonly bundleId: string;
  readonly trackedPid: number | null;
  readonly flags: ReadonlyArray<string>;
  readonly timeoutSeconds: number;
  readonly processState: Effect.Effect<MailProcessState>;
  readonly trigger: Effect.Effect<void, E>;
  readonly isDone: (state: MailProcessState) => boolean;
}): Effect.Effect<MailProcessState, E> =>
  Effect.scoped(
    Effect.gen(function* () {
      const lines = yield* openMailLifecycleLines({
        spawner: options.spawner,
        bundleId: options.bundleId,
        flags: options.flags,
        durationSeconds: options.timeoutSeconds,
        getTrackedPid: Effect.succeed(options.trackedPid),
      });
      yield* options.trigger;
      const initial = yield* options.processState;
      if (options.isDone(initial)) return initial;
      const matched = yield* lines.pipe(
        Stream.mapEffect(() => options.processState),
        Stream.filter(options.isDone),
        Stream.runHead,
        Effect.timeoutOption(Duration.seconds(options.timeoutSeconds + 1)),
        Effect.map(Option.flatten),
        Effect.orElseSucceed(() => Option.none<MailProcessState>()),
      );
      if (Option.isSome(matched)) return matched.value;
      return yield* options.processState;
    }),
  );

/**
 * Opens the app as a normal app, in front, with its Dock icon and window, and reads back what
 * happened. A quietly started app opened this way becomes a normal app again: Launch Services
 * turns it back into a foreground app. Fails when the last look finds it not running, or still
 * without its Dock icon.
 */
export const showNormally = Effect.fn("quietMail.showNormally")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const before = yield* processState;
  const state = yield* waitForProcessTransition({
    spawner,
    bundleId: target.bundleId,
    trackedPid: before.pid,
    flags: [
      "+kLSNotifyApplicationLaunch",
      "+kLSNotifyLaunchFinished",
      "+kLSNotifyApplicationTypeChanged",
      "+kLSNotifyApplicationShown",
    ],
    timeoutSeconds: SHOW_WAIT_SECONDS,
    processState,
    trigger: openWith(spawner, "showMail", openArguments(target, [])),
    isDone: (current) => current.running && !current.quiet,
  });
  if (!state.running) return yield* startFailure("showMail", "mailNotRunning", null);
  if (state.quiet) return yield* startFailure("showMail", "scriptFailed", null);
  if (state.pid !== null) yield* setMailQoS(spawner, state.pid, "normal");
  const seen = yield* askLauncher(spawner, "inspect", target, decodeSeen);
  if (Option.isNone(seen)) {
    yield* Effect.logInfo("Showed Mail as a normal app; its windows could not be read.");
    return;
  }
  if (!seen.value.running) return yield* startFailure("showMail", "mailNotRunning", null);
  yield* Effect.logInfo(`Showed Mail as a normal app: ${describeSeen(seen.value, false)}.`);
});

const quitAndStartQuietly = Effect.fn("quietMail.quitAndStartQuietly")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
  scriptName: "hideMail" | "restartMail",
) {
  const before = yield* processState;
  const state = yield* waitForProcessTransition({
    spawner,
    bundleId: target.bundleId,
    trackedPid: before.pid,
    flags: ["+kLSNotifyApplicationDeath", "+kLSNotifyApplicationAbnormalDeath"],
    timeoutSeconds: QUIT_WAIT_SECONDS,
    processState,
    trigger: Effect.gen(function* () {
      const reply = yield* askLauncher(spawner, "quit", target, decodeQuitReply);
      if (Option.isNone(reply)) {
        yield* Effect.logWarning(
          "Asking Mail to quit gave no answer; waiting to see whether it quits.",
        );
      } else if (reply.value.running && !reply.value.asked) {
        yield* Effect.logWarning("Mail could not be asked to quit.");
        return yield* startFailure(scriptName, "scriptFailed", null);
      }
    }),
    isDone: (current) => !current.running,
  });
  if (state.running) {
    yield* Effect.logWarning("Asked Mail to quit, but it is still running; left it as it is.");
    return yield* new MailDidNotQuitError();
  }
  yield* Effect.logInfo("Mail quit; starting it again in the background.");
  yield* startInBackground(spawner, target, processState);
});

/**
 * Puts an app running as a normal app back in the background with no Dock icon. macOS cannot take
 * a running app's Dock icon away, so it asks the app to quit the way the Dock's Quit does, waits
 * up to ten seconds for it to exit and starts it again with `startInBackground`. An app that is
 * quiet or not running is left as it is. An app that does not exit is left running, never killed
 * and never started a second time, and the call fails with `MailDidNotQuitError`.
 *
 * Only called by the person's Show Apple Mail toggle; `restartQuietly` handles the explicit
 * "Restart Apple Mail in background" command. Nothing else may quit Mail.
 */
export const putBackQuietly = Effect.fn("quietMail.putBackQuietly")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const before = yield* processState;
  if (!before.running || before.quiet) return;
  yield* quitAndStartQuietly(spawner, target, processState, "hideMail");
});

/**
 * Restarts a running app quietly in the background with no Dock icon, or starts it quietly when
 * stopped. Lets the person reclaim a long-lived Mail process's memory without bringing Mail to
 * the foreground. Only called when the person explicitly asks for it.
 */
export const restartQuietly = Effect.fn("quietMail.restartQuietly")(function* (
  spawner: Spawner,
  target: QuietTarget,
  processState: Effect.Effect<MailProcessState>,
) {
  const before = yield* processState;
  if (!before.running) {
    yield* startInBackground(spawner, target, processState);
    return;
  }
  yield* quitAndStartQuietly(spawner, target, processState, "restartMail");
});
