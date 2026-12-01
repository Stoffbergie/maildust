import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

/**
 * Where Mailbridge's inbox starts. With a time set, the inbox shows a conversation only when its
 * newest inbox message arrived at or after it, or it is flagged, or it is back from a snooze and
 * still marked; older mail is treated as settled. Nothing changes on the mail server.
 */
export const InboxStart = Schema.Struct({
  /** Null shows everything the server's inboxes hold. */
  startsAt: Schema.NullOr(IsoDateTime),
  /** Whether the owner has answered the day-one question, so it is never asked again. */
  decided: Schema.Boolean,
  /** How many conversations the server's inboxes hold, older mail included. */
  conversations: NonNegativeInt,
});
export type InboxStart = typeof InboxStart.Type;

/** Sets where the inbox starts, or clears it with null; either answers the day-one question. */
export const SetInboxStartInput = Schema.Struct({
  startsAt: Schema.NullOr(IsoDateTime),
});
export type SetInboxStartInput = typeof SetInboxStartInput.Type;
