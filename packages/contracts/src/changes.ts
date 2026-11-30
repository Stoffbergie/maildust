import * as Schema from "effect/Schema";

import { MailboxId, MessageId, MessageKey, NonNegativeInt } from "./baseSchemas.ts";

/**
 * What changed in the store, so clients refresh only what is on screen. `sequence` grows by one
 * per event. The first event of every subscription is `synced`; `resync` means the server lost
 * track and clients should refetch everything they show.
 */
export const MailChange = Schema.TaggedUnion({
  synced: { sequence: NonNegativeInt },
  changed: {
    sequence: NonNegativeInt,
    accountsChanged: Schema.Boolean,
    /** Mailboxes whose counts or contents changed. */
    mailboxIds: Schema.Array(MailboxId),
    /** Messages that were added or whose read, flag or label state changed. */
    messageIds: Schema.Array(MessageId),
    /** Messages that left a mailbox, by their old id. */
    removedMessageIds: Schema.Array(MessageId),
    /** Keys of every message above, to follow a message across a move. */
    messageKeys: Schema.Array(MessageKey),
  },
  resync: { sequence: NonNegativeInt },
});
export type MailChange = typeof MailChange.Type;
