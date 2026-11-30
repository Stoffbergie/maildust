import * as Schema from "effect/Schema";

/**
 * How a sender is best shown in a list. `project` when the mail is about a repository or list
 * (GitHub, mailing lists) and the person acting is kept in `person`; `company` when the sender is
 * a role account such as `noreply`; `fromAddress` when a missing name was read off `first.last@`.
 */
export const SenderDisplayKind = Schema.Literals([
  "unchanged",
  "project",
  "company",
  "fromAddress",
]);
export type SenderDisplayKind = typeof SenderDisplayKind.Type;

export const SenderDisplayName = Schema.Struct({
  name: Schema.String,
  /** The display name exactly as the message gave it, or null when it gave none. */
  original: Schema.NullOr(Schema.String),
  kind: SenderDisplayKind,
  person: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
});
export type SenderDisplayName = typeof SenderDisplayName.Type;
