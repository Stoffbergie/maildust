import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as MailScriptingReadOnly from "./MailScriptingReadOnly.ts";
import * as MailScriptingReal from "./MailScriptingReal.ts";
import * as MailScriptingRecording from "./MailScriptingRecording.ts";

export class RealScriptingNeedsRealStoreError extends Schema.TaggedError<RealScriptingNeedsRealStoreError>()(
  "RealScriptingNeedsRealStoreError",
  {},
) {
  override get message(): string {
    return "Scripting the real Mail needs the real store, so ids from fake data never reach Mail. Set MAILBRIDGE_SCRIPTING=recording to drive the real adapters against fake data.";
  }
}

/**
 * The scripting backend shared by the controller, the send pipeline and the engine, chosen by
 * `ServerConfig.scripting`: `real` drives Apple Mail, `recording` captures each script and answers
 * from the fake mailbox, and `readonly` refuses every script so nothing can reach Mail.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    if (config.scripting === "readonly") return MailScriptingReadOnly.layer;
    if (config.scripting === "recording") return MailScriptingRecording.layer;
    if (config.adapters.store === "fake") {
      return yield* new RealScriptingNeedsRealStoreError();
    }
    return MailScriptingReal.layer;
  }),
);
