import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { MailScripting, readOnlyRefusal, type MailScript } from "./MailScripting.ts";
import { readMailFootprintBytes } from "./mailMemory.ts";
import { watchMailLifecycle } from "./mailProcessWatcher.ts";
import { MAIL_TARGET } from "./quietMail.ts";
import { readMailProcessState } from "./MailScriptingReal.ts";

const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* Effect.logInfo("Read-only mode: no script or launch will reach Mail.");

  const run = (script: MailScript) =>
    Effect.logInfo(`Refused Mail script ${script.name}: read-only mode.`).pipe(
      Effect.andThen(Effect.fail(readOnlyRefusal(script.name))),
    );

  const launchHidden = Effect.logInfo("Refused to start Mail: read-only mode.").pipe(
    Effect.andThen(Effect.fail(readOnlyRefusal("launchHidden"))),
  );

  const keepMailOutOfSight = () =>
    Effect.logInfo("Refused Mail script keepMailInvisible: read-only mode.").pipe(
      Effect.andThen(Effect.fail(readOnlyRefusal("keepMailInvisible"))),
    );

  const showMail = Effect.logInfo("Refused to show Mail: read-only mode.").pipe(
    Effect.andThen(Effect.fail(readOnlyRefusal("showMail"))),
  );

  const hideMail = Effect.logInfo("Refused to put Mail in the background: read-only mode.").pipe(
    Effect.andThen(Effect.fail(readOnlyRefusal("hideMail"))),
  );

  const restartMailQuietly = Effect.logInfo(
    "Refused to restart Mail in the background: read-only mode.",
  ).pipe(Effect.andThen(Effect.fail(readOnlyRefusal("restartMail"))));

  return MailScripting.of({
    run,
    processState: readMailProcessState(spawner),
    launchHidden,
    keepMailOutOfSight,
    showMail,
    hideMail,
    restartMailQuietly,
    optimizeQuietMail: Effect.succeed(0),
    restoreMailQoS: Effect.fn("MailScriptingReadOnly.restoreMailQoS")(() => Effect.void),
    watchLifecycle: (getTrackedPid) =>
      watchMailLifecycle(spawner, MAIL_TARGET.bundleId, getTrackedPid),
    readFootprintBytes: Effect.fn("MailScriptingReadOnly.readFootprintBytes")((pid: number) =>
      readMailFootprintBytes(spawner, pid),
    ),
    idleEvents: Stream.empty,
    automationAccess: Effect.succeed("unknown"),
    readOnly: true,
  });
});

/**
 * Refuses every script and every launch with a typed read-only error, so the real store can be
 * read with no way for anything to reach Mail. Mail's process state still comes from Launch
 * Services, which never talks to Mail.
 */
export const layer = Layer.effect(MailScripting, make).pipe(Layer.provide(NodeServices.layer));
