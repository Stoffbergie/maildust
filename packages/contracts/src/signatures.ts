import * as Schema from "effect/Schema";

import { AccountId, NonEmptyString } from "./baseSchemas.ts";

/** One of the user's Mail signatures, ready for a rich-text editor and for plain text. */
export const MailSignature = Schema.Struct({
  id: NonEmptyString,
  name: Schema.String,
  /** Safe to insert into the editor: no scripts, images inlined as data URIs. */
  html: Schema.String,
  text: Schema.String,
});
export type MailSignature = typeof MailSignature.Type;

/** Which signatures an account can use, and the one Mail puts on its new messages. */
export const AccountSignatures = Schema.Struct({
  accountId: AccountId,
  signatureIds: Schema.Array(NonEmptyString),
  /** Null when the account adds no signature. */
  selectedId: Schema.NullOr(NonEmptyString),
});
export type AccountSignatures = typeof AccountSignatures.Type;

export const SignaturesResult = Schema.Struct({
  signatures: Schema.Array(MailSignature),
  accounts: Schema.Array(AccountSignatures),
});
export type SignaturesResult = typeof SignaturesResult.Type;
