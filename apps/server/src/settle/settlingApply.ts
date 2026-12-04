import type { MessageActionInput } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as MailController from "../controller/MailController.ts";
import { Settles } from "./Settles.ts";

/**
 * Carries out a message action and records what it settled, so mail settled in the app and over
 * a local connection orders Settled the same way.
 */
export const makeSettlingApply = Effect.gen(function* () {
  const controller = yield* MailController.MailController;
  const settles = yield* Settles;
  return Effect.fn("Settles.settlingApply")(function* (input: MessageActionInput) {
    const startedAtMillis = yield* Clock.currentTimeMillis;
    const result = yield* controller.apply(input);
    yield* settles.note(input, result, startedAtMillis);
    return result;
  });
});
