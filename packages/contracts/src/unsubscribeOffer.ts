import * as Schema from "effect/Schema";

import { EmailAddress, IsoDateTime, NonEmptyString } from "./baseSchemas.ts";

/**
 * One way a message offers to unsubscribe. `oneClick` is RFC 8058: a POST from the server, no
 * page. `email` sends a message to the list. `page` loads a web page that may ask for the address
 * or a confirming press; `source` says whether it came from the headers or a link in the body.
 */
export const UnsubscribeMethod = Schema.TaggedUnion({
  oneClick: { url: NonEmptyString },
  email: { address: EmailAddress, subject: Schema.String, body: Schema.String },
  page: { url: NonEmptyString, source: Schema.Literals(["header", "body"]) },
});
export type UnsubscribeMethod = typeof UnsubscribeMethod.Type;

export const UnsubscribeMethodKind = Schema.Literals(["oneClick", "email", "page"]);
export type UnsubscribeMethodKind = typeof UnsubscribeMethodKind.Type;

/** What a message offers, with its methods in the order they will be tried. */
export const UnsubscribeOffer = Schema.Struct({
  methods: Schema.Array(UnsubscribeMethod).check(Schema.isMinLength(1)),
  /** The best method, which decides how the UI can describe the action. */
  preferred: UnsubscribeMethodKind,
  /** Identifies the list across messages: its List-Id, or its sender when it has none. */
  listKey: NonEmptyString,
  /** When Mailbridge unsubscribed from this list, if it did. */
  unsubscribedAt: Schema.NullOr(IsoDateTime),
});
export type UnsubscribeOffer = typeof UnsubscribeOffer.Type;
