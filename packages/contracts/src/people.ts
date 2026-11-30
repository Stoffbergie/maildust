import * as Schema from "effect/Schema";

import { Address, EmailAddress, IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

export const MAX_PEOPLE_RESULTS = 20;
const MAX_RECIPIENTS = 50;

const Recipients = Schema.Array(EmailAddress).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_RECIPIENTS),
);
const Limit = NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_PEOPLE_RESULTS));

export const PeopleSearchInput = Schema.Struct({
  /** What has been typed in a recipient field: parts of a name or an address. */
  query: Schema.String.check(Schema.isMaxLength(200)),
  limit: Schema.optionalKey(Limit),
});
export type PeopleSearchInput = typeof PeopleSearchInput.Type;

/** Someone the user has exchanged mail with, named as they appear in real correspondence. */
export const PersonMatch = Schema.Struct({
  address: EmailAddress,
  name: Schema.NullOr(Schema.String),
  sentCount: NonNegativeInt,
  lastSentAt: Schema.NullOr(IsoDateTime),
  receivedCount: NonNegativeInt,
  lastReceivedAt: Schema.NullOr(IsoDateTime),
});
export type PersonMatch = typeof PersonMatch.Type;

/** Best first: who the user writes to most and most recently, then who writes to the user. */
export const PeopleSearchResult = Schema.Struct({
  people: Schema.Array(PersonMatch),
});
export type PeopleSearchResult = typeof PeopleSearchResult.Type;

export const UsuallyIncludedInput = Schema.Struct({
  /** Everyone already on the draft. None of them is suggested back. */
  recipients: Recipients,
  limit: Schema.optionalKey(Limit),
});
export type UsuallyIncludedInput = typeof UsuallyIncludedInput.Type;

export const UsualCompanion = Schema.Struct({
  address: EmailAddress,
  name: Schema.NullOr(Schema.String),
  /** Messages this person shared with the draft's recipients. At least two. */
  together: NonNegativeInt,
  lastTogetherAt: IsoDateTime,
});
export type UsualCompanion = typeof UsualCompanion.Type;

export const UsuallyIncluded = Schema.Struct({
  people: Schema.Array(UsualCompanion),
});
export type UsuallyIncluded = typeof UsuallyIncluded.Type;

export const GreetingInput = Schema.Struct({
  /**
   * The draft's To recipients with the names the draft shows. Cc does not change who a message
   * greets; the names pick the right person behind a shared address.
   */
  to: Schema.Array(Address).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_RECIPIENTS)),
});
export type GreetingInput = typeof GreetingInput.Type;

/** How the user opened their recent messages to exactly these people, ready to insert. */
export const Greeting = Schema.Struct({
  /** Plain text such as "Hi Mariam," for the editor to insert as the first line. */
  text: Schema.String,
  word: Schema.String,
  name: Schema.NullOr(Schema.String),
  timesUsed: NonNegativeInt,
  lastUsedAt: IsoDateTime,
});
export type Greeting = typeof Greeting.Type;

export const GreetingResult = Schema.Struct({
  greeting: Schema.NullOr(Greeting),
});
export type GreetingResult = typeof GreetingResult.Type;
