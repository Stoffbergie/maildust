import type { Address, Draft, DraftAttachment } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class MessageBuildError extends Schema.TaggedError<MessageBuildError>()(
  "MessageBuildError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "The message could not be built.";
  }
}

/** The recipients both the built headers and Mail's redirect use, so they can never disagree. */
export interface DraftRecipients {
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
}

export function draftRecipients(draft: Draft): DraftRecipients {
  return { to: draft.to, cc: draft.cc, bcc: draft.bcc };
}

export function recipientAddresses(addresses: ReadonlyArray<Address>): ReadonlyArray<string> {
  return addresses.map((address) => address.address);
}

const FROM_LINE = /^>*From /m;

/**
 * A text part with a line starting `From ` goes out base64, so the mbox file never needs that line
 * escaped and the message reaches Mail byte for byte whichever way Mail reads the escapes.
 */
function transferEncodingFor(content: string): "base64" | undefined {
  if (FROM_LINE.test(content)) return "base64";
  return undefined;
}

function headerAddress(address: Address) {
  if (address.name === null || address.name === "") return address.address;
  return { name: address.name, address: address.address };
}

/**
 * The draft carries no inline flag, so an attachment counts as an inline image when the HTML
 * refers to it as `cid:<file name>`.
 */
/** The composer rejects an empty body given as an object, so an empty body goes in as a plain string. */
function bodyPart(content: string) {
  if (content === "") return "";
  const contentTransferEncoding: "base64" | false = transferEncodingFor(content) ?? false;
  return { content, contentTransferEncoding };
}

function isReferencedInline(attachment: DraftAttachment, html: string | null): boolean {
  if (html === null) return false;
  return html.includes(`cid:${attachment.fileName}`);
}

function composerAttachment(attachment: DraftAttachment, html: string | null) {
  const content = Buffer.from(attachment.data);
  if (isReferencedInline(attachment, html)) {
    return {
      filename: attachment.fileName,
      contentType: attachment.mimeType,
      content,
      cid: attachment.fileName,
      contentDisposition: "inline",
    };
  }
  return { filename: attachment.fileName, contentType: attachment.mimeType, content };
}

function references(draft: Draft): ReadonlyArray<string> {
  const context = draft.replyContext;
  if (context === null) return [];
  if (context.inReplyTo === null || context.references.includes(context.inReplyTo)) {
    return context.references;
  }
  return [...context.references, context.inReplyTo];
}

/**
 * Builds the complete RFC 822 message for a draft with LF line endings: text and HTML
 * alternatives, attachments and inline images, encoded non-ASCII headers and file names, `Date`,
 * the given `Message-ID`, and threading headers from the reply context. Bcc never appears in the
 * headers; it reaches Mail only as redirect recipients.
 */
export const buildMessage = Effect.fn("buildMessage")(function* (options: {
  readonly draft: Draft;
  /** The account's sender name; the From header is `Name <address>` when there is one. */
  readonly fromName: string | null;
  readonly messageId: string;
  readonly date: Date;
}) {
  const { draft } = options;
  const recipients = draftRecipients(draft);
  const threading = references(draft);
  const { default: MailComposer } = yield* Effect.tryPromise({
    try: () => import("nodemailer/lib/mail-composer"),
    catch: (cause) => new MessageBuildError({ cause }),
  });
  const composer = new MailComposer({
    from: headerAddress({ name: options.fromName, address: draft.fromAddress }),
    to: recipients.to.map(headerAddress),
    cc: recipients.cc.length === 0 ? undefined : recipients.cc.map(headerAddress),
    subject: draft.subject,
    messageId: options.messageId,
    date: options.date,
    inReplyTo: draft.replyContext?.inReplyTo ?? undefined,
    references: threading.length === 0 ? undefined : [...threading],
    text: bodyPart(draft.text),
    html: draft.html === null || draft.html === "" ? undefined : bodyPart(draft.html),
    icalEvent:
      draft.calendarReply === undefined
        ? undefined
        : { method: "REPLY", filename: "invite.ics", content: draft.calendarReply },
    attachments: draft.attachments.map((attachment) => composerAttachment(attachment, draft.html)),
    newline: "linux",
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const built = yield* Effect.tryPromise({
    try: () => composer.compile().build(),
    catch: (cause) => new MessageBuildError({ cause }),
  });
  return new Uint8Array(built);
});
