import * as Schema from "effect/Schema";

import { EmailAddress, NonNegativeInt } from "./baseSchemas.ts";
import { MessageRef } from "./mail.ts";

export const SenderSweepInput = Schema.Struct({
  /** Any message from the sender to sweep. */
  message: MessageRef,
});
export type SenderSweepInput = typeof SenderSweepInput.Type;

/**
 * What a sender has in the inboxes, across all accounts. `messages` holds every inbox message the
 * sender wrote, newest first, ready to pass to `messages.act` in batches of at most
 * `MAX_ACTION_MESSAGES`; `conversations` counts the conversations they are in. Other people's
 * messages in those conversations are left out.
 */
export const SenderSweep = Schema.Struct({
  address: EmailAddress,
  conversations: NonNegativeInt,
  messages: Schema.Array(MessageRef),
});
export type SenderSweep = typeof SenderSweep.Type;
