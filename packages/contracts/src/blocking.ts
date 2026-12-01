import * as Schema from "effect/Schema";

import { EmailAddress, IsoDateTime } from "./baseSchemas.ts";

/** One blocked sender: an exact address, lower case, and when it was blocked. */
export const BlockedSender = Schema.Struct({
  address: EmailAddress,
  blockedAt: IsoDateTime,
});
export type BlockedSender = typeof BlockedSender.Type;

/** Every blocked sender, most recently blocked first. */
export const BlockedSenders = Schema.Struct({
  senders: Schema.Array(BlockedSender),
});
export type BlockedSenders = typeof BlockedSenders.Type;

/** The block list after a block, and whether this block added the address. */
export const BlockSenderResult = Schema.Struct({
  senders: Schema.Array(BlockedSender),
  /** False when the address was already blocked. */
  added: Schema.Boolean,
});
export type BlockSenderResult = typeof BlockSenderResult.Type;

export const BlockSenderInput = Schema.Struct({
  /** An exact address, never a domain. It is kept in lower case. */
  address: EmailAddress,
});
export type BlockSenderInput = typeof BlockSenderInput.Type;

export const BlockRefusedReason = Schema.Literals(["ownAddress", "notAnAddress"]);
export type BlockRefusedReason = typeof BlockRefusedReason.Type;

export class BlockRefusedError extends Schema.TaggedError<BlockRefusedError>()(
  "BlockRefusedError",
  { reason: BlockRefusedReason },
) {
  override get message(): string {
    switch (this.reason) {
      case "ownAddress":
        return "That is one of your own addresses.";
      case "notAnAddress":
        return "Only an exact email address can be blocked.";
    }
  }
}

export class BlockListNotSavedError extends Schema.TaggedError<BlockListNotSavedError>()(
  "BlockListNotSavedError",
  {},
) {
  override get message(): string {
    return "The block list could not be saved, so nothing changed.";
  }
}
