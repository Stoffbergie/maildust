import { MailControllerUnavailableError, type EngineStatus } from "@maildust/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as MailStore from "../store/MailStore.ts";
import * as MailEngine from "./MailEngine.ts";
import { makeConversationOrderReader } from "./mailPreferences.ts";
import * as MailScripting from "./MailScripting.ts";
import * as MailScriptingLayer from "./MailScriptingLayer.ts";
import { checkForNewMailScript } from "./scripts/checkMailScripts.ts";

const POLL_INTERVAL = "2 seconds";
const LAUNCH_POLL_INTERVAL = "100 millis";
const LAUNCH_POLL_ATTEMPTS = 150;

function storeState(status: EngineStatus): string {
  if (status.store._tag === "unavailable") return status.store.reason;
  return "readable";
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

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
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
    return status;
  });

  const current = yield* SubscriptionRef.make(yield* readStatus);

  const refresh = Effect.gen(function* () {
    const next = yield* readStatus;
    const previous = yield* SubscriptionRef.get(current);
    if (!sameStatus(previous, next)) yield* SubscriptionRef.set(current, next);
    return next;
  });

  yield* refresh.pipe(Effect.repeat(Schedule.spaced(POLL_INTERVAL)), Effect.forkScoped);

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
    if (before.running) return;
    yield* Effect.logInfo("Mail is not running; starting it in the background.");
    yield* scripting.launchHidden.pipe(Effect.mapError(MailScripting.toControllerUnavailable));
    const started = yield* waitUntilRunning;
    yield* refresh;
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
    Effect.asVoid,
    Effect.withSpan("MailEngineReal.hideMail"),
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
    checkMail,
  });
});

/** Reads Mail's state from Launch Services and the store, and keeps Mail running out of sight. */
export const layer = Layer.effect(MailEngine.MailEngine, make).pipe(
  Layer.provide(MailScriptingLayer.layer),
);
