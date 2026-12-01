import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";

/** A real point in time, written as ISO; anything that does not read as one is refused. */
export const InboxStartTime = Schema.String.check(
  Schema.makeFilter((value: string) => Number.isFinite(Date.parse(value)) || "a real time"),
);
export type InboxStartTime = typeof InboxStartTime.Type;

/**
 * Where Mailbridge's inbox starts. With a time set, the inbox shows a conversation only when its
 * newest inbox message arrived at or after it, or it is flagged, or it is back from a snooze and
 * still marked; older mail is treated as settled. Nothing changes on the mail server.
 */
export const InboxStart = Schema.Struct({
  /** Null shows everything the server's inboxes hold. */
  startsAt: Schema.NullOr(InboxStartTime),
  /** Whether the owner has answered the day-one question, so it is never asked again. */
  decided: Schema.Boolean,
  /** How many conversations the server's inboxes hold, older mail included; null when unread. */
  conversations: Schema.NullOr(NonNegativeInt),
});
export type InboxStart = typeof InboxStart.Type;

/** Sets where the inbox starts, or clears it with null; either answers the day-one question. */
export const SetInboxStartInput = Schema.Struct({
  startsAt: Schema.NullOr(InboxStartTime),
});
export type SetInboxStartInput = typeof SetInboxStartInput.Type;
