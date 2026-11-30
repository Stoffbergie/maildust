import * as Schema from "effect/Schema";

import { AccountId, EmailAddress, IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

export const MAX_IDENTITY_HISTORY_ADDRESSES = 50;

/** How one of the user's own addresses has been used with one correspondent. */
export const IdentityUsage = Schema.Struct({
  /** The user's own address, lower case. */
  address: EmailAddress,
  /** The account that sends from this address, when one does. */
  accountId: Schema.NullOr(AccountId),
  /** Messages the user sent from this address to the correspondent. */
  sentCount: NonNegativeInt,
  lastSentAt: Schema.NullOr(IsoDateTime),
  /** Messages the correspondent sent to this address. */
  receivedCount: NonNegativeInt,
  lastReceivedAt: Schema.NullOr(IsoDateTime),
});
export type IdentityUsage = typeof IdentityUsage.Type;

/** Everything the store shows about the user's own addresses and one correspondent. */
export const CorrespondentHistory = Schema.Struct({
  /** The address asked about, lower case. */
  address: EmailAddress,
  /** Display names this correspondent has gone by, most used first. */
  names: Schema.Array(Schema.String),
  /** Most used first. Empty when the user and this correspondent have never exchanged mail. */
  identities: Schema.Array(IdentityUsage),
});
export type CorrespondentHistory = typeof CorrespondentHistory.Type;

export const IdentityHistoryInput = Schema.Struct({
  addresses: Schema.Array(EmailAddress).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_IDENTITY_HISTORY_ADDRESSES),
  ),
});
export type IdentityHistoryInput = typeof IdentityHistoryInput.Type;

/** One entry per distinct address asked about, in the order asked. */
export const IdentityHistory = Schema.Struct({
  correspondents: Schema.Array(CorrespondentHistory),
});
export type IdentityHistory = typeof IdentityHistory.Type;
