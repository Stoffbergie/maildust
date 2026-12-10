import {
  MailControllerUnavailableError,
  type EngineStatus,
  type MailMemoryReclaimResult,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as SendActivity from "../send/SendActivity.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailEngine from "./MailEngine.ts";
import {
  MAIL_RECLAIM_COOLDOWN_MILLIS,
  MAIL_RECYCLE_FOOTPRINT_BYTES,
  decideMailMemoryStep,
} from "./mailMemory.ts";
import { makeConversationOrderReader } from "./mailPreferences.ts";
import * as MailScripting from "./MailScripting.ts";
import * as MailScriptingLayer from "./MailScriptingLayer.ts";
import { checkForNewMailScript } from "./scripts/checkMailScripts.ts";

const SETUP_POLL_INTERVAL = "2 seconds";
const LIFECYCLE_COALESCE_DELAY = "50 millis";
const VIEWER_CLOSE_SETTLE_DELAY = "2 seconds";
const LAUNCH_POLL_INTERVAL = "100 millis";
const LAUNCH_POLL_ATTEMPTS = 150;

function storeState(status: EngineStatus): string {
  if (status.store._tag === "unavailable") return status.store.reason;
  return "readable";
}

function needsSetupPoll(status: EngineStatus): boolean {
  if (status.store._tag === "unavailable") return true;
  if (status.searchIndex.state === "building") return true;
  if (status.mode !== "live") return false;
  return status.mail.running && status.automation === "notDetermined";
}

function sameStatus(left: EngineStatus, right: EngineStatus): boolean {
  return (
    storeState(left) === storeState(right) &&
    left.mail.running === right.mail.running &&
    left.mail.syncing === right.mail.syncing &&
    left.mail.normalApp === right.mail.normalApp &&
    left.automation === right.automation &&
    left.searchIndex.state === right.searchIndex.state &&
    left.searchIndex.indexed === right.searchIndex.indexed &&
    left.searchIndex.total === right.searchIndex.total &&
    left.conversationOrder === right.conversationOrder
  );
}

function formatMegabytes(bytes: number | null): string {
  if (bytes === null) return "unknown";
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const sendActivity = yield* SendActivity.SendActivity;
  const scripting = yield* MailScripting.MailScripting;
  const conversationOrder = yield* makeConversationOrderReader;

  const readStatus = Effect.gen(function* () {
    const access = yield* store.access;
    const mailProcess = yield* scripting.processState;
    const status: EngineStatus = {
      mode: scripting.readOnly ? "readOnly" : "live",
      store: access,
      mail: {
        running: mailProcess.running,
        syncing: mailProcess.running,
        normalApp: mailProcess.running && !mailProcess.quiet,
      },
      automation: yield* scripting.automationAccess,
      searchIndex: yield* store.searchIndexStatus,
      conversationOrder: yield* conversationOrder,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
    };
    const atMillis = yield* Clock.currentTimeMillis;
    return { status, mailProcess, atMillis };
  });

  const firstRead = yield* readStatus;
  const current = yield* SubscriptionRef.make(firstRead.status);
  const lastFullRead = yield* Ref.make(firstRead);
  const setupNeeded = yield* Queue.sliding<void>(1);
  const refreshRequests = yield* Queue.sliding<void>(1);
  const optimizedPid = yield* Ref.make<number | null>(null);
  const uiBusy = yield* Ref.make(false);
  const lastReclaimAt = yield* Ref.make<number | null>(null);
  const reclaimLock = yield* Semaphore.make(1);

  const recordOptimizedPid = Effect.gen(function* () {
    const latest = yield* Ref.get(lastFullRead);
    if (latest.mailProcess.quiet && latest.mailProcess.pid !== null) {
      yield* Ref.set(optimizedPid, latest.mailProcess.pid);
    }
  });

  const refresh = Effect.gen(function* () {
    const previousRead = yield* Ref.get(lastFullRead);
    const next = yield* readStatus;
    yield* Ref.set(lastFullRead, next);
    if (
      previousRead.mailProcess.quiet &&
      next.mailProcess.running &&
      !next.mailProcess.quiet &&
      next.mailProcess.pid !== null
    ) {
      yield* scripting.restoreMailQoS(next.mailProcess.pid);
    }
    const previous = yield* SubscriptionRef.get(current);
    if (!sameStatus(previous, next.status)) yield* SubscriptionRef.set(current, next.status);
    if (needsSetupPoll(next.status)) yield* Queue.offer(setupNeeded, undefined);
    return next.status;
  });

  const requestRefresh = Queue.offer(refreshRequests, undefined).pipe(Effect.asVoid);

  const runRefreshRequests = Effect.gen(function* () {
    yield* Queue.take(refreshRequests);
    yield* Effect.sleep(LIFECYCLE_COALESCE_DELAY);
    yield* Queue.clear(refreshRequests);
    yield* refresh;
  }).pipe(Effect.forever);
  yield* Effect.forkScoped(runRefreshRequests);

  const trackedPid = Effect.map(Ref.get(lastFullRead), (last) => last.mailProcess.pid);
  yield* scripting.watchLifecycle(trackedPid).pipe(
    Stream.runForEach(() => requestRefresh),
    Effect.forkScoped,
  );

  const setupPollLoop = Effect.gen(function* () {
    const status = yield* SubscriptionRef.get(current);
    if (!needsSetupPoll(status)) {
      yield* Queue.take(setupNeeded);
      return;
    }
    yield* Effect.sleep(SETUP_POLL_INTERVAL);
    yield* refresh;
  }).pipe(Effect.forever);
  yield* Effect.forkScoped(setupPollLoop);

  const waitUntilRunning = Effect.gen(function* () {
    for (let attempt = 0; attempt < LAUNCH_POLL_ATTEMPTS; attempt += 1) {
      const mailProcess = yield* scripting.processState;
      if (mailProcess.running) return true;
      yield* Effect.sleep(LAUNCH_POLL_INTERVAL);
    }
    return false;
  });

  const ensureMailRunning = Effect.gen(function* () {
    const before = yield* scripting.processState;
    if (before.running) {
      if (before.quiet && before.pid !== null && (yield* Ref.get(optimizedPid)) !== before.pid) {
        yield* Ref.set(optimizedPid, before.pid);
        yield* scripting.optimizeQuietMail;
      }
      return;
    }
    yield* Effect.logInfo("Mail is not running; starting it in the background.");
    yield* scripting.launchHidden.pipe(Effect.mapError(MailScripting.toControllerUnavailable));
    const started = yield* waitUntilRunning;
    yield* refresh;
    yield* recordOptimizedPid;
    if (!started) return yield* new MailControllerUnavailableError({ reason: "mailNotRunning" });
  }).pipe(Effect.withSpan("MailEngineReal.ensureMailRunning"));

  const showMail = scripting.showMail.pipe(
    Effect.mapError(MailScripting.toControllerUnavailable),
    Effect.andThen(refresh),
    Effect.asVoid,
    Effect.withSpan("MailEngineReal.showMail"),
  );

  const hideMail = scripting.hideMail.pipe(
    Effect.mapError(MailScripting.hideFailureToControllerUnavailable),
    Effect.ensuring(refresh),
    Effect.andThen(recordOptimizedPid),
    Effect.asVoid,
    Effect.withSpan("MailEngineReal.hideMail"),
  );

  const restartMail = scripting.restartMailQuietly.pipe(
    Effect.mapError(MailScripting.hideFailureToControllerUnavailable),
    Effect.ensuring(refresh),
    Effect.andThen(recordOptimizedPid),
    Effect.asVoid,
    Effect.withSpan("MailEngineReal.restartMail"),
  );

  const setUiBusy = Effect.fn("MailEngineReal.setUiBusy")((busy: boolean) => Ref.set(uiBusy, busy));

  const reclaimMailMemory: Effect.Effect<MailMemoryReclaimResult> = reclaimLock
    .withPermits(1)(
      Effect.gen(function* () {
        if (scripting.readOnly || (yield* Ref.get(uiBusy))) {
          return { action: "skipped" as const, beforeBytes: null, afterBytes: null };
        }
        const now = yield* Clock.currentTimeMillis;
        const lastAt = yield* Ref.get(lastReclaimAt);
        if (lastAt !== null && now - lastAt < MAIL_RECLAIM_COOLDOWN_MILLIS) {
          return { action: "skipped" as const, beforeBytes: null, afterBytes: null };
        }
        const activeSends = yield* sendActivity.activeCount;
        const state = yield* scripting.processState;
        if (!state.running || !state.quiet || state.pid === null || activeSends > 0) {
          return { action: "skipped" as const, beforeBytes: null, afterBytes: null };
        }
        const beforeBytes = yield* scripting.readFootprintBytes(state.pid);
        const step = decideMailMemoryStep(beforeBytes);
        if (step === "skip") {
          return { action: "skipped" as const, beforeBytes, afterBytes: beforeBytes };
        }

        const closed = yield* scripting.optimizeQuietMail;
        let afterCloseBytes = beforeBytes;
        if (closed > 0) {
          yield* Effect.sleep(VIEWER_CLOSE_SETTLE_DELAY);
          afterCloseBytes = yield* scripting.readFootprintBytes(state.pid);
          if (afterCloseBytes === null || afterCloseBytes < MAIL_RECYCLE_FOOTPRINT_BYTES) {
            yield* Ref.set(lastReclaimAt, now);
            yield* Effect.logInfo(
              `Reclaimed quiet Mail memory by closing ${closed} viewer window(s): ${formatMegabytes(beforeBytes)} -> ${formatMegabytes(afterCloseBytes)}.`,
            );
            return { action: "closedViewers" as const, beforeBytes, afterBytes: afterCloseBytes };
          }
        }

        if (step !== "restart") {
          yield* Ref.set(lastReclaimAt, now);
          return { action: "skipped" as const, beforeBytes, afterBytes: afterCloseBytes };
        }

        const activeSendsBeforeRestart = yield* sendActivity.activeCount;
        const stateBeforeRestart = yield* scripting.processState;
        if (
          activeSendsBeforeRestart > 0 ||
          (yield* Ref.get(uiBusy)) ||
          !stateBeforeRestart.running ||
          !stateBeforeRestart.quiet
        ) {
          return { action: "skipped" as const, beforeBytes, afterBytes: afterCloseBytes };
        }

        const restarted = yield* scripting.restartMailQuietly.pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning("Skipped automatic Mail memory recycle.", error).pipe(
              Effect.as(false),
            ),
          ),
        );
        yield* refresh;
        yield* Ref.set(lastReclaimAt, now);
        if (!restarted) {
          return { action: "skipped" as const, beforeBytes, afterBytes: afterCloseBytes };
        }

        const afterState = yield* scripting.processState;
        if (afterState.quiet && afterState.pid !== null) {
          yield* Ref.set(optimizedPid, afterState.pid);
        }
        const afterBytes =
          afterState.pid !== null ? yield* scripting.readFootprintBytes(afterState.pid) : null;
        yield* Effect.logInfo(
          `Recycled quiet Mail process to reclaim memory: ${formatMegabytes(beforeBytes)} -> ${formatMegabytes(afterBytes)}.`,
        );
        return { action: "restarted" as const, beforeBytes, afterBytes };
      }),
    )
    .pipe(Effect.withSpan("MailEngineReal.reclaimMailMemory"));

  yield* scripting.idleEvents.pipe(
    Stream.runForEach(() => reclaimMailMemory.pipe(Effect.ignore)),
    Effect.forkScoped,
  );

  const checkMail = scripting
    .run(checkForNewMailScript())
    .pipe(
      Effect.mapError(MailScripting.toControllerUnavailable),
      Effect.asVoid,
      Effect.withSpan("MailEngineReal.checkMail"),
    );

  return MailEngine.MailEngine.of({
    status: refresh,
    statusChanges: SubscriptionRef.changes(current),
    ensureMailRunning,
    showMail,
    hideMail,
    restartMail,
    reclaimMailMemory,
    setUiBusy,
    checkMail,
  });
});

/** Reads Mail's state from Launch Services and the store, and keeps Mail running out of sight. */
export const layer = Layer.effect(MailEngine.MailEngine, make).pipe(
  Layer.provide(MailScriptingLayer.layer),
);
