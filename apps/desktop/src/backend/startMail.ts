import { MAIL_METHODS } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import { DesktopMailClient } from "./DesktopMailClient.ts";

const appBecameActive = Stream.callback<void>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = () => {
        Queue.offerUnsafe(queue, undefined);
      };
      Electron.app.on("did-become-active", listener);
      return listener;
    }),
    (listener) => Effect.sync(() => Electron.app.off("did-become-active", listener)),
  ),
);

/**
 * Keeps Apple Mail running in the background with no Dock icon, so mail keeps syncing. At start
 * the server starts Mail when it is not running, or moves a running Mail out of the Dock when
 * nobody is using it; each time Mailbridge comes to the front it looks again at a running Mail.
 * The server never shows or activates Mail.
 */
export const keepMailInBackground = Effect.gen(function* () {
  const client = yield* DesktopMailClient;
  const askServer = Effect.fn("desktop.askServerToKeepMail")(
    function* (when: "start" | "active") {
      const status = yield* client[MAIL_METHODS.engineGetStatus]({});
      if (status.mode !== "live") return;
      if (when === "active" && !status.mail.running) return;
      yield* client[MAIL_METHODS.engineStartMail]({});
    },
    Effect.catch((error) => Effect.logWarning("Could not keep Apple Mail running.", error)),
  );
  yield* askServer("start");
  yield* appBecameActive.pipe(Stream.runForEach(() => askServer("active")));
}).pipe(Effect.withSpan("desktop.keepMailInBackground"));
