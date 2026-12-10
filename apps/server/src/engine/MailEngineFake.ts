import { MailControllerUnavailableError, type EngineStatus } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { isoAt } from "../fake/fakeSeed.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailEngine from "./MailEngine.ts";

/** An engine problem to pretend, so each state of the interface can be seen with fake data. */
const FAKE_ENGINE_STATES = [
  "healthy",
  "mailNotRunning",
  "automationDenied",
  "fullDiskAccess",
] as const;

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* MailStore.MailStore;
  const pretend = yield* Config.Literals(FAKE_ENGINE_STATES, "MAILDUST_FAKE_ENGINE").pipe(
    Config.withDefault("healthy"),
  );

  const readStatus = Effect.gen(function* () {
    const access = yield* store.access;
    const status: EngineStatus = {
      mode: config.scripting === "readonly" ? "readOnly" : "live",
      store:
        pretend === "fullDiskAccess"
          ? { _tag: "unavailable", reason: "fullDiskAccessRequired" }
          : access,
      mail: {
        running: pretend !== "mailNotRunning",
        syncing: Duration.toMillis(config.fakeArrivalInterval) > 0,
        normalApp: false,
      },
      automation: pretend === "automationDenied" ? "denied" : "allowed",
      searchIndex: yield* store.searchIndexStatus,
      conversationOrder: "newestFirst",
      checkedAt: isoAt(yield* Clock.currentTimeMillis),
    };
    return status;
  });

  const current = yield* SubscriptionRef.make(yield* readStatus);

  return MailEngine.MailEngine.of({
    status: readStatus.pipe(Effect.tap((status) => SubscriptionRef.set(current, status))),
    statusChanges: SubscriptionRef.changes(current),
    ensureMailRunning:
      config.scripting === "readonly"
        ? Effect.fail(new MailControllerUnavailableError({ reason: "readOnly" }))
        : Effect.void,
    showMail:
      config.scripting === "readonly"
        ? Effect.fail(new MailControllerUnavailableError({ reason: "readOnly" }))
        : Effect.void,
    hideMail:
      config.scripting === "readonly"
        ? Effect.fail(new MailControllerUnavailableError({ reason: "readOnly" }))
        : Effect.void,
    restartMail:
      config.scripting === "readonly"
        ? Effect.fail(new MailControllerUnavailableError({ reason: "readOnly" }))
        : Effect.void,
    reclaimMailMemory: Effect.succeed({
      action: "skipped" as const,
      beforeBytes: null,
      afterBytes: null,
    }),
    setUiBusy: Effect.fn("MailEngineFake.setUiBusy")(() => Effect.void),
    checkMail:
      config.scripting === "readonly"
        ? Effect.fail(new MailControllerUnavailableError({ reason: "readOnly" }))
        : Effect.void,
  });
});

export const layer = Layer.effect(MailEngine.MailEngine, make);
