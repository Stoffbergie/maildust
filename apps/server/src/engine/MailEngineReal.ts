import { MailControllerUnavailableError, type EngineStatus } from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as MailStore from "../store/MailStore.ts";
import * as MailEngine from "./MailEngine.ts";
import * as MailScripting from "./MailScripting.ts";
import * as MailScriptingLayer from "./MailScriptingLayer.ts";

const POLL_INTERVAL = "2 seconds";
const LAUNCH_POLL_INTERVAL = "100 millis";
const LAUNCH_POLL_ATTEMPTS = 150;
const RESTART_DELAY = "1 second";
const RESTARTS_BEFORE_GIVING_UP = 2;
const STAYED_UP_MILLIS = 60_000;

/** What the engine last saw of Mail, to start it again after someone quits it. */
interface MailWatch {
  readonly running: boolean;
  readonly runningSince: number;
  readonly restarts: number;
}

function storeState(status: EngineStatus): string {
  if (status.store._tag === "unavailable") return status.store.reason;
  return "readable";
}

function sameStatus(left: EngineStatus, right: EngineStatus): boolean {
  return (
    storeState(left) === storeState(right) &&
    left.mail.running === right.mail.running &&
    left.mail.syncing === right.mail.syncing &&
    left.automation === right.automation &&
    left.searchIndex.state === right.searchIndex.state &&
    left.searchIndex.indexed === right.searchIndex.indexed &&
    left.searchIndex.total === right.searchIndex.total
  );
}

/**
 * The engine over a scripting backend. Exported so a development harness can run it against a
 * stand-in app.
 */
export const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const scripting = yield* MailScripting.MailScripting;

  const readStatus = Effect.gen(function* () {
    const access = yield* store.access;
    const mailProcess = yield* scripting.processState;
    const status: EngineStatus = {
      mode: scripting.readOnly ? "readOnly" : "live",
      store: access,
      mail: { running: mailProcess.running, syncing: mailProcess.running },
      automation: yield* scripting.automationAccess,
      searchIndex: yield* store.searchIndexStatus,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
    };
    return status;
  });

  const current = yield* SubscriptionRef.make(yield* readStatus);

  const refresh = Effect.gen(function* () {
    const next = yield* readStatus;
    const previous = yield* SubscriptionRef.get(current);
    if (!sameStatus(previous, next)) yield* SubscriptionRef.set(current, next);
    return next;
  });

  const waitUntilRunning = Effect.gen(function* () {
    for (let attempt = 0; attempt < LAUNCH_POLL_ATTEMPTS; attempt += 1) {
      const mailProcess = yield* scripting.processState;
      if (mailProcess.running) return true;
      yield* Effect.sleep(LAUNCH_POLL_INTERVAL);
    }
    return false;
  });

  const startLock = yield* Semaphore.make(1);

  const startMail = Effect.gen(function* () {
    const before = yield* scripting.processState;
    if (before.running) return;
    yield* Effect.logInfo("Mail is not running; starting it in the background.");
    yield* scripting.launchHidden.pipe(Effect.mapError(MailScripting.toControllerUnavailable));
    const started = yield* waitUntilRunning;
    yield* refresh;
    if (!started) return yield* new MailControllerUnavailableError({ reason: "mailNotRunning" });
  });

  const ensureMailRunning = startLock
    .withPermits(1)(startMail)
    .pipe(Effect.withSpan("MailEngineReal.ensureMailRunning"));

  const watch = yield* Ref.make<MailWatch>({
    running: (yield* SubscriptionRef.get(current)).mail.running,
    runningSince: yield* Clock.currentTimeMillis,
    restarts: 0,
  });

  const restartAfterStop = Effect.fn("MailEngineReal.restartAfterStop")(function* (
    stoppedAt: number,
  ) {
    const previous = yield* Ref.get(watch);
    const stayedUp = stoppedAt - previous.runningSince >= STAYED_UP_MILLIS;
    const restarts = stayedUp ? 0 : previous.restarts;
    if (restarts >= RESTARTS_BEFORE_GIVING_UP) {
      yield* Ref.set(watch, { ...previous, running: false, restarts });
      yield* Effect.logWarning("Mail keeps stopping soon after being started; leaving it stopped.");
      return;
    }
    yield* Ref.set(watch, { ...previous, running: false, restarts: restarts + 1 });
    yield* Effect.logInfo("Mail stopped; starting it again in the background.");
    yield* Effect.sleep(RESTART_DELAY);
    yield* ensureMailRunning.pipe(
      Effect.catch((error) => Effect.logWarning("Could not start Mail again.", error)),
    );
  });

  const followMail = Effect.fn("MailEngineReal.followMail")(function* (status: EngineStatus) {
    const now = yield* Clock.currentTimeMillis;
    const previous = yield* Ref.get(watch);
    const running = status.mail.running;
    if (running === previous.running) return;
    if (running) {
      yield* Ref.set(watch, { ...previous, running: true, runningSince: now });
      return;
    }
    if (scripting.readOnly) {
      yield* Ref.set(watch, { ...previous, running: false });
      return;
    }
    yield* restartAfterStop(now);
  });

  yield* refresh.pipe(
    Effect.flatMap(followMail),
    Effect.repeat(Schedule.spaced(POLL_INTERVAL)),
    Effect.forkScoped,
  );

  const showMail = scripting.showMail.pipe(
    Effect.mapError(MailScripting.toControllerUnavailable),
    Effect.andThen(refresh),
    Effect.asVoid,
    Effect.withSpan("MailEngineReal.showMail"),
  );

  return MailEngine.MailEngine.of({
    status: refresh,
    statusChanges: SubscriptionRef.changes(current),
    ensureMailRunning,
    showMail,
  });
});

/** Reads Mail's state from Launch Services and the store, and keeps Mail running out of sight. */
export const layer = Layer.effect(MailEngine.MailEngine, make).pipe(
  Layer.provide(MailScriptingLayer.layer),
);
