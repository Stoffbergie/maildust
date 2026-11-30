import { MailControllerUnavailableError, type EngineStatus } from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { isoAt } from "../fake/fakeSeed.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailEngine from "./MailEngine.ts";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* MailStore.MailStore;

  const readStatus = Effect.gen(function* () {
    const status: EngineStatus = {
      mode: config.scripting === "readonly" ? "readOnly" : "live",
      store: yield* store.access,
      mail: { running: true, syncing: Duration.toMillis(config.fakeArrivalInterval) > 0 },
      automation: "allowed",
      searchIndex: yield* store.searchIndexStatus,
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
  });
});

export const layer = Layer.effect(MailEngine.MailEngine, make);
