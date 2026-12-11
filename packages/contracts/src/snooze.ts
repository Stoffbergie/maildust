import * as Schema from "effect/Schema";

import { ConversationId, IsoDateTime, MessageKey } from "./baseSchemas.ts";

export const MAX_SNOOZE_TARGETS = 500;
export const MAX_SNOOZE_KEYS = 200;

/** A calendar day in the owner's time zone, as `2026-12-04`. */
export const LocalDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
export type LocalDate = typeof LocalDate.Type;

/** Why a snooze ends when it does: a time the owner chose, the day before a deadline, or a follow-up if nobody replies. */
export const SnoozeReason = Schema.TaggedUnion({
  time: {},
  beforeDue: { dueOn: LocalDate },
  noReply: {},
});
export type SnoozeReason = typeof SnoozeReason.Type;

/**
 * Maildust's own snooze state on a list row. `snoozed` rows wait under Snoozed until `wakeAt`;
 * `returned` rows are back in the inbox and say so until they are opened or acted on, or for 30
 * days; `seen` rows no longer say so and stay where they came back until they are settled, moved or
 * snoozed.
 */
export const SnoozeMark = Schema.TaggedUnion({
  snoozed: { wakeAt: IsoDateTime, reason: SnoozeReason },
  returned: { wakeAt: IsoDateTime, reason: SnoozeReason },
  seen: { wakeAt: IsoDateTime, reason: SnoozeReason },
});
export type SnoozeMark = typeof SnoozeMark.Type;

/** A conversation as the owner saw it: its messages' keys find it again after any move. */
export const SnoozeTarget = Schema.Struct({
  conversationId: ConversationId,
  keys: Schema.Array(MessageKey).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_SNOOZE_KEYS)),
});
export type SnoozeTarget = typeof SnoozeTarget.Type;

/**
 * `snooze` hides conversations until `wakeAt`; `cancel` forgets a snooze as if it never happened;
 * `wake` brings snoozed ones back now; `dismiss` takes the mark off returned ones and keeps them
 * where they came back; `clear` removes a returned or seen hold completely.
 */
export const SnoozeCommand = Schema.TaggedUnion({
  snooze: { wakeAt: IsoDateTime, reason: SnoozeReason },
  cancel: {},
  wake: {},
  dismiss: {},
  clear: {},
});
export type SnoozeCommand = typeof SnoozeCommand.Type;

export const SnoozeInput = Schema.Struct({
  command: SnoozeCommand,
  targets: Schema.Array(SnoozeTarget).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_SNOOZE_TARGETS),
  ),
});
export type SnoozeInput = typeof SnoozeInput.Type;

/** A deadline an email states, as the day it falls on in the owner's time zone. */
export const Deadline = Schema.Struct({
  dueOn: LocalDate,
});
export type Deadline = typeof Deadline.Type;
