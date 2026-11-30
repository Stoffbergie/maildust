import { MAIL_METHODS } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";

import { DesktopMailClient } from "./DesktopMailClient.ts";

/**
 * At every start, asks the server to start Apple Mail hidden in the background when it is not
 * running, so mail keeps syncing. The server never shows or activates Mail.
 */
export const startMailIfStopped = Effect.gen(function* () {
  const client = yield* DesktopMailClient;
  const status = yield* client[MAIL_METHODS.engineGetStatus]({});
  if (status.mail.running || status.mode !== "live") return;
  yield* Effect.logInfo("Apple Mail is not running; asking the server to start it hidden.");
  yield* client[MAIL_METHODS.engineStartMail]({});
}).pipe(
  Effect.catch((error) => Effect.logWarning("Could not start Apple Mail.", error)),
  Effect.withSpan("desktop.startMailIfStopped"),
);
