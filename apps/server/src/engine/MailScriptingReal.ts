import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { AutomationAccess } from "@maildust/contracts";

import {
  AppleScriptErrorNumbers,
  MailScriptError,
  MailScripting,
  reasonForErrorNumber,
  type MailProcessState,
  type MailScript,
} from "./MailScripting.ts";
import { readMailFootprintBytes } from "./mailMemory.ts";
import { watchMailLifecycle } from "./mailProcessWatcher.ts";
import {
  MAIL_TARGET,
  putBackQuietly,
  restartQuietly,
  setMailQoS,
  showNormally,
  startInBackground,
  type QuietTarget,
} from "./quietMail.ts";
import { closeMailViewersScript, keepMailInvisibleScript } from "./scripts/sendScripts.ts";

const DEFAULT_TIMEOUT_MILLIS = 30_000;
const MAIL_BUNDLE_ID = MAIL_TARGET.bundleId;
const AUTOMATION_RECHECK_MILLIS = 15_000;
const AUTOMATION_CHECK_TIMEOUT = "5 seconds";
const IDLE_WORKER_TIMEOUT = Duration.minutes(2);
const NO_ERROR = 0;

/**
 * Asks macOS whether this process may send Mail Apple events, without asking the user and without
 * sending Mail an event: `AEDeterminePermissionToAutomateTarget` with `askUserIfNeeded` off.
 * Prints the OSStatus it returns.
 */
const AUTOMATION_CHECK_SOURCE = String.raw`
ObjC.import("Foundation");
ObjC.bindFunction("AEDeterminePermissionToAutomateTarget", ["int", ["void *", "unsigned int", "unsigned int", "bool"]]);
function run() {
  const target = $.NSAppleEventDescriptor.descriptorWithBundleIdentifier("${MAIL_BUNDLE_ID}");
  const anyEvent = 0x2a2a2a2a;
  return String($.AEDeterminePermissionToAutomateTarget(target.aeDesc, anyEvent, anyEvent, false));
}
`;

function automationAccessFor(status: number): AutomationAccess {
  switch (status) {
    case NO_ERROR:
      return "allowed";
    case AppleScriptErrorNumbers.eventNotPermitted:
      return "denied";
    case AppleScriptErrorNumbers.eventWouldRequireUserConsent:
      return "notDetermined";
    default:
      return "unknown";
  }
}

/** Whether a script's reply lines say Mail refused an Apple event for lack of permission. */
function repliedNotPermitted(text: string): boolean {
  return text.split("\n").includes(String(AppleScriptErrorNumbers.eventNotPermitted));
}

/**
 * A JavaScript for Automation program that stays running and executes one AppleScript per line
 * of JSON on stdin, answering with one line of JSON on stdout. It saves the ~110 ms that starting
 * `osascript` costs on every command. Both directions are kept to ASCII so chunk boundaries never
 * split a character.
 */
const WORKER_SOURCE = String.raw`
ObjC.import("Foundation");
const app = Application.currentApplication();
app.includeStandardAdditions = true;
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, function (character) {
    return "\\u" + ("000" + character.charCodeAt(0).toString(16)).slice(-4);
  });
}
function execute(request) {
  try {
    const result = app.runScript(request.source, { in: "AppleScript" });
    const text = result === undefined || result === null ? "" : String(result);
    return { id: request.id, ok: true, text: text };
  } catch (error) {
    const number = typeof error.errorNumber === "number" ? error.errorNumber : -2700;
    return { id: request.id, ok: false, number: number };
  }
}
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  const output = $.NSFileHandle.fileHandleWithStandardOutput;
  let buffer = "";
  for (;;) {
    const data = input.availableData;
    if (Number(data.length) === 0) return "";
    buffer += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const reply = execute(JSON.parse(line));
      output.writeData($(asciiJson(reply) + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
      newline = buffer.indexOf("\n");
    }
  }
}
`;

const WorkerReply = Schema.Union([
  Schema.Struct({ id: Schema.Number, ok: Schema.Literal(true), text: Schema.String }),
  Schema.Struct({ id: Schema.Number, ok: Schema.Literal(false), number: Schema.Number }),
]);
type WorkerReply = typeof WorkerReply.Type;
const decodeWorkerReply = Schema.decodeUnknownOption(Schema.fromJsonString(WorkerReply));

type WorkerEvent =
  | { readonly _tag: "reply"; readonly reply: WorkerReply }
  | { readonly _tag: "exited" };

interface Worker {
  readonly scope: Scope.Closeable;
  readonly pid: number;
  readonly requests: Queue.Queue<Uint8Array>;
  readonly events: Queue.Queue<WorkerEvent>;
  readonly alive: Ref.Ref<boolean>;
}

function toAsciiJsonLine(value: unknown): Uint8Array {
  const json = JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return new TextEncoder().encode(`${json}\n`);
}

/** Reads Launch Services' record for Mail: present only while Mail runs. */
export function parseLaunchServicesInfo(output: string): MailProcessState {
  const pidMatch = /"pid"\s*=\s*(\d+)/.exec(output);
  const parsedPid = pidMatch === null ? null : Number(pidMatch[1]);
  const pid = parsedPid !== null && parsedPid > 0 ? parsedPid : null;
  const running = pid !== null;
  const hidden = /"Hidden"\s*=\s*true/.test(output);
  const quiet = /"ApplicationType"\s*=\s*"UIElement"/.test(output);
  return { running, hidden: running && hidden, quiet: running && quiet, pid };
}

/** Whether an app runs, is hidden and has no Dock icon, asked of Launch Services. Never an Apple event. */
export const readProcessState = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  bundleId: string,
) =>
  spawner.string(ChildProcess.make("lsappinfo", ["info", "-long", bundleId])).pipe(
    Effect.map(parseLaunchServicesInfo),
    Effect.catch((error) =>
      Effect.logWarning("Could not read Mail's process state.", error).pipe(
        Effect.as<MailProcessState>({ running: false, hidden: false, quiet: false, pid: null }),
      ),
    ),
  );

/** Whether Mail runs, is hidden and has no Dock icon, from `lsappinfo`. Never an Apple event. */
export const readMailProcessState = (spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) =>
  readProcessState(spawner, MAIL_BUNDLE_ID);

/**
 * Builds the scripting backend for an app. `target` is Mail everywhere but in development, where
 * a stand-in app can take its place for starting and showing; scripts are always sent as written.
 */
export const makeFor = Effect.fn("MailScriptingReal.makeFor")(function* (target: QuietTarget) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const layerScope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const current = yield* Ref.make(Option.none<Worker>());
  const lastUsedAt = yield* Ref.make(0);
  const workerStarted = yield* Queue.sliding<void>(1);
  const idleNotifications = yield* PubSub.unbounded<void>();
  const nextRequestId = yield* Ref.make(0);

  const startWorker = Effect.gen(function* () {
    const scope = yield* Scope.fork(layerScope);
    const requests = yield* Queue.unbounded<Uint8Array>();
    const events = yield* Queue.unbounded<WorkerEvent>();
    const alive = yield* Ref.make(true);
    const command = ChildProcess.make("osascript", ["-l", "JavaScript", "-e", WORKER_SOURCE], {
      stdin: { stream: Stream.fromQueue(requests) },
      forceKillAfter: "1 second",
    });
    const handle = yield* spawner.spawn(command).pipe(Scope.provide(scope));
    const markExited = Ref.set(alive, false).pipe(
      Effect.andThen(Queue.offer(events, { _tag: "exited" })),
    );
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        Option.match(decodeWorkerReply(line), {
          onNone: () => Effect.logWarning("The scripting worker wrote a line it should not have."),
          onSome: (reply) => Queue.offer(events, { _tag: "reply", reply }),
        }),
      ),
      Effect.ignore,
      Effect.ensuring(markExited),
      Effect.forkIn(scope),
    );
    yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkIn(scope));
    yield* Effect.logDebug(`Started the scripting worker, pid ${handle.pid}.`);
    const worker: Worker = { scope, pid: handle.pid, requests, events, alive };
    return worker;
  });

  const stopWorker = (worker: Worker) =>
    Ref.set(current, Option.none()).pipe(
      Effect.andThen(Scope.close(worker.scope, Exit.void)),
      Effect.andThen(Effect.logDebug(`Stopped the scripting worker, pid ${worker.pid}.`)),
    );

  const liveWorker = Effect.gen(function* () {
    const existing = yield* Ref.get(current);
    if (Option.isSome(existing)) {
      if (yield* Ref.get(existing.value.alive)) return existing.value;
      yield* stopWorker(existing.value);
    }
    const started = yield* startWorker;
    yield* Ref.set(current, Option.some(started));
    yield* Queue.offer(workerStarted, undefined);
    return started;
  });

  const awaitReply = Effect.fn("MailScriptingReal.awaitReply")(function* (
    worker: Worker,
    requestId: number,
  ) {
    for (;;) {
      const event = yield* Queue.take(worker.events);
      if (event._tag === "exited") return Option.none<WorkerReply>();
      if (event.reply.id === requestId) return Option.some(event.reply);
    }
  });

  const processState = readProcessState(spawner, target.bundleId);
  const observedAutomation = yield* Ref.make<AutomationAccess>("unknown");
  const lastAutomationCheck = yield* Ref.make<{
    readonly atMillis: number;
    readonly access: AutomationAccess;
  } | null>(null);

  const failure = (
    script: MailScript,
    reason: MailScriptError["reason"],
    errorNumber: number | null,
  ) => new MailScriptError({ script: script.name, reason, errorNumber });

  const runLocked = Effect.fn("MailScriptingReal.run")(function* (
    script: MailScript,
    timeoutMillis: number,
    when?: Effect.Effect<boolean>,
  ) {
    const state = yield* processState;
    if (!state.running) return yield* failure(script, "mailNotRunning", null);
    const worker = yield* liveWorker.pipe(
      Effect.mapError(() => failure(script, "workerFailed", null)),
    );
    yield* Ref.set(lastUsedAt, yield* Clock.currentTimeMillis);
    if (when !== undefined && !(yield* when)) return yield* failure(script, "skipped", null);
    const requestId = yield* Ref.updateAndGet(nextRequestId, (value) => value + 1);
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Queue.offer(worker.requests, toAsciiJsonLine({ id: requestId, source: script.source }));
    const outcome = yield* awaitReply(worker, requestId).pipe(Effect.timeoutOption(timeoutMillis));
    const finishedAt = yield* Clock.currentTimeMillis;
    yield* Ref.set(lastUsedAt, finishedAt);
    const elapsed = finishedAt - startedAt;
    if (Option.isNone(outcome)) {
      yield* Effect.logWarning(`Mail script ${script.name} timed out after ${elapsed} ms.`);
      yield* stopWorker(worker);
      return yield* failure(script, "timedOut", null);
    }
    if (Option.isNone(outcome.value)) {
      yield* stopWorker(worker);
      return yield* failure(script, "workerFailed", null);
    }
    const reply = outcome.value.value;
    yield* Effect.logDebug(`Mail script ${script.name} returned in ${elapsed} ms.`);
    if (reply.ok) {
      yield* Ref.set(observedAutomation, repliedNotPermitted(reply.text) ? "denied" : "allowed");
      return reply.text;
    }
    if (reply.number === AppleScriptErrorNumbers.eventNotPermitted) {
      yield* Ref.set(observedAutomation, "denied");
    }
    return yield* failure(script, reasonForErrorNumber(reply.number), reply.number);
  });

  const retireIdleWorker = Effect.gen(function* () {
    const existing = yield* Ref.get(current);
    if (Option.isNone(existing)) {
      yield* Queue.take(workerStarted);
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const remaining = Duration.toMillis(IDLE_WORKER_TIMEOUT) - (now - (yield* Ref.get(lastUsedAt)));
    if (remaining > 0) {
      yield* Effect.sleep(Duration.millis(remaining));
      return;
    }
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const active = yield* Ref.get(current);
        if (Option.isNone(active)) return;
        const checkedAt = yield* Clock.currentTimeMillis;
        if (checkedAt - (yield* Ref.get(lastUsedAt)) < Duration.toMillis(IDLE_WORKER_TIMEOUT)) {
          return;
        }
        yield* stopWorker(active.value);
        yield* PubSub.publish(idleNotifications, undefined);
      }),
    );
  }).pipe(Effect.forever);
  yield* Effect.forkScoped(retireIdleWorker);

  const checkAutomation = spawner
    .string(ChildProcess.make("osascript", ["-l", "JavaScript", "-e", AUTOMATION_CHECK_SOURCE]))
    .pipe(
      Effect.timeout(AUTOMATION_CHECK_TIMEOUT),
      Effect.map((output) => {
        const status = Number(output.trim());
        if (output.trim() === "" || !Number.isInteger(status)) return "unknown";
        return automationAccessFor(status);
      }),
      Effect.catch((error) =>
        Effect.logWarning("Could not check Mail automation permission.", error).pipe(
          Effect.as<AutomationAccess>("unknown"),
        ),
      ),
    );

  const automationAccess = Effect.gen(function* () {
    const observed = yield* Ref.get(observedAutomation);
    if (observed === "allowed") return observed;
    const mailProcess = yield* processState;
    if (!mailProcess.running) return observed;
    const now = yield* Clock.currentTimeMillis;
    const last = yield* Ref.get(lastAutomationCheck);
    if (last !== null && now - last.atMillis < AUTOMATION_RECHECK_MILLIS) {
      return last.access === "unknown" ? observed : last.access;
    }
    const checked = yield* checkAutomation;
    yield* Ref.set(lastAutomationCheck, { atMillis: now, access: checked });
    if (checked === "unknown") return observed;
    if (checked === "allowed" || checked === "denied") yield* Ref.set(observedAutomation, checked);
    return checked;
  }).pipe(Effect.withSpan("MailScriptingReal.automationAccess"));

  const optimizeQuietMailLocked = Effect.gen(function* () {
    const state = yield* processState;
    if (!state.running || (!state.quiet && !state.hidden)) return 0;
    if (state.quiet && state.pid !== null) {
      yield* setMailQoS(spawner, state.pid, "background");
    }
    if (target.bundleId !== MAIL_BUNDLE_ID) return 0;
    const permission = yield* automationAccess;
    if (permission !== "allowed") return 0;
    const closedText = yield* runLocked(closeMailViewersScript(), 10_000).pipe(
      Effect.catch((error) =>
        Effect.logDebug(`Skipped closing quiet Mail viewers: ${error.reason}.`).pipe(
          Effect.as("0"),
        ),
      ),
    );
    const closed = Number.parseInt(closedText.trim(), 10);
    const closedCount = Number.isFinite(closed) && closed > 0 ? closed : 0;
    if (closedCount > 0) {
      yield* Effect.logInfo(`Closed ${closedCount} quiet Mail viewer window(s) to save memory.`);
    }
    return closedCount;
  });

  const run = (
    script: MailScript,
    options?: { readonly timeoutMillis?: number; readonly when?: Effect.Effect<boolean> },
  ) =>
    lock.withPermits(1)(
      runLocked(script, options?.timeoutMillis ?? DEFAULT_TIMEOUT_MILLIS, options?.when),
    );

  const launchHidden = lock.withPermits(1)(
    Effect.gen(function* () {
      const state = yield* processState;
      if (!state.running) {
        yield* startInBackground(spawner, target, processState);
      }
      yield* optimizeQuietMailLocked;
    }),
  );

  const keepMailOutOfSight = (options?: { readonly timeoutMillis?: number }) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* processState;
        const outOfSight = state.hidden || state.quiet;
        if (!outOfSight) return "0";
        return yield* runLocked(
          keepMailInvisibleScript(),
          options?.timeoutMillis ?? DEFAULT_TIMEOUT_MILLIS,
        );
      }),
    );

  const showMail = lock.withPermits(1)(showNormally(spawner, target, processState));

  const hideMail = lock
    .withPermits(1)(
      putBackQuietly(spawner, target, processState).pipe(Effect.andThen(optimizeQuietMailLocked)),
    )
    .pipe(Effect.asVoid, Effect.uninterruptible);

  const restartMailQuietly = lock
    .withPermits(1)(
      restartQuietly(spawner, target, processState).pipe(Effect.andThen(optimizeQuietMailLocked)),
    )
    .pipe(Effect.asVoid, Effect.uninterruptible);

  const optimizeQuietMail = lock.withPermits(1)(optimizeQuietMailLocked);

  const restoreMailQoS = Effect.fn("MailScriptingReal.restoreMailQoS")((pid: number) =>
    setMailQoS(spawner, pid, "normal"),
  );

  const watchLifecycle = (getTrackedPid: Effect.Effect<number | null>) =>
    watchMailLifecycle(spawner, target.bundleId, getTrackedPid);

  const readFootprintBytes = (pid: number) => readMailFootprintBytes(spawner, pid);

  const idleEvents = Stream.unwrap(
    Effect.map(PubSub.subscribe(idleNotifications), (subscription) =>
      Stream.fromSubscription(subscription),
    ),
  );

  return MailScripting.of({
    run,
    processState,
    launchHidden,
    keepMailOutOfSight,
    showMail,
    hideMail,
    restartMailQuietly,
    optimizeQuietMail,
    restoreMailQoS,
    watchLifecycle,
    readFootprintBytes,
    idleEvents,
    automationAccess,
    readOnly: false,
  });
});

/** Runs scripts against the real Apple Mail through one long-lived `osascript` worker. */
export const layer = Layer.effect(MailScripting, makeFor(MAIL_TARGET)).pipe(
  Layer.provide(NodeServices.layer),
);
