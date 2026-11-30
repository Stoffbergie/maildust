import * as Schema from "effect/Schema";

export const NonEmptyString = Schema.String.check(Schema.isNonEmpty());
export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const IsoDateTime = Schema.String;
export type IsoDateTime = typeof IsoDateTime.Type;

const makeEntityId = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  NonEmptyString.pipe(Schema.brand<Brand>(brand));

export const AccountId = makeEntityId("AccountId");
export type AccountId = typeof AccountId.Type;

export const MailboxId = makeEntityId("MailboxId");
export type MailboxId = typeof MailboxId.Type;

/** The store's row id for a message. It changes when the message moves between mailboxes. */
export const MessageId = makeEntityId("MessageId");
export type MessageId = typeof MessageId.Type;

/**
 * A message's identity across moves: its RFC 822 Message-ID, or a server-derived stand-in when
 * the message has none. Copies of one message in two mailboxes share a key.
 */
export const MessageKey = makeEntityId("MessageKey");
export type MessageKey = typeof MessageKey.Type;

export const ConversationId = makeEntityId("ConversationId");
export type ConversationId = typeof ConversationId.Type;

export const AttachmentId = makeEntityId("AttachmentId");
export type AttachmentId = typeof AttachmentId.Type;

/** Chosen by the client, so a retried send never sends twice. */
export const SendId = makeEntityId("SendId");
export type SendId = typeof SendId.Type;

/** Opaque to clients; only the server that issued it can read it. */
export const MessageCursor = makeEntityId("MessageCursor");
export type MessageCursor = typeof MessageCursor.Type;

export const EmailAddress = NonEmptyString;

export const Address = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  address: EmailAddress,
});
export type Address = typeof Address.Type;
