import * as Schema from "effect/Schema";

import { NonEmptyString } from "./baseSchemas.ts";

/** A one-time or verification code, as the message wrote it and ready to paste. */
export const MessageCode = Schema.Struct({
  /** What to copy: the code without spaces or dashes a site would reject. */
  value: NonEmptyString,
  /** The code as the message showed it, for display. */
  shown: NonEmptyString,
});
export type MessageCode = typeof MessageCode.Type;

/** The one button the message is about, such as "Verify email" or "View invoice". */
export const MessageMainAction = Schema.Struct({
  label: NonEmptyString,
  url: NonEmptyString,
});
export type MessageMainAction = typeof MessageMainAction.Type;

/**
 * What can be done with a transactional message without opening it. Each part is null unless the
 * message leaves no doubt: a wrong code or link is worse than none.
 */
export const QuickActions = Schema.Struct({
  code: Schema.NullOr(MessageCode),
  action: Schema.NullOr(MessageMainAction),
});
export type QuickActions = typeof QuickActions.Type;
