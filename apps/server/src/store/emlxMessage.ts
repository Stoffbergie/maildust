import {
  AttachmentId,
  type Address,
  type AttachmentMeta,
  type MessageBody,
  type ReplyHeaders,
} from "@maildust/contracts";
import { decodeEncodedWords } from "@maildust/shared/encodedWords";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AddressObject, Attachment, EmailAddress, ParsedMail } from "mailparser";

import { needsBytesToDescribe, withPreviewFacts } from "../attachmentPreview/previewFacts.ts";
import { bytesAccess, withFileAccess } from "../attachmentPreview/randomAccess.ts";
import {
  type CalendarPart,
  MAX_CALENDAR_PART_BYTES,
  inviteFromParts,
  isCalendarPart,
} from "../invites/calendarInvite.ts";
import type { CatalogMailbox } from "./mailboxCatalog.ts";
import type { MailStoreLocation } from "./MailStoreDatabase.ts";
import { htmlToPlainText, sanitizeMessageHtml, type InlineImages } from "./messageHtml.ts";

const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;
const OMITTED_PART_HEADER = "x-apple-content-length";
/**
 * The longest a message may take to parse. Real mail parses in well under a second; a few
 * malformed messages leave the parser waiting forever, and would hold the reader and stall the
 * search index behind them.
 */
const MAX_PARSE_TIME = Duration.seconds(10);

export class MessageParseError extends Schema.TaggedError<MessageParseError>()(
  "MessageParseError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "A message file could not be parsed.";
  }
}

export interface MessageFile {
  readonly raw: Uint8Array;
  readonly isPartial: boolean;
}

export interface MessageFileStat {
  readonly path: string;
  readonly isPartial: boolean;
  readonly size: number;
  readonly mtimeMillis: number | null;
}

export interface ResolvedAttachment {
  readonly meta: AttachmentMeta;
  /** The part's bytes when the message file carries them. */
  readonly bytes: Uint8Array | null;
  /** Where Mail saved the part when it downloaded it apart from a partial message file. */
  readonly downloadedPath: string | null;
}

export interface ParsedMessage {
  readonly mail: ParsedMail;
  readonly attachments: ReadonlyArray<ResolvedAttachment>;
}

/**
 * The folder holding a message's file: the account folder, one `.mbox` folder per path segment,
 * the store id, then `Data` and the digits of `rowId / 1000` in reverse order.
 */
export function messageDataDirectory(
  location: MailStoreLocation,
  mailbox: CatalogMailbox,
  rowId: number,
): string {
  const thousands = Math.floor(rowId / 1000);
  const digits = thousands === 0 ? [] : String(thousands).split("").reverse();
  return [
    location.versionRoot,
    mailbox.accountId,
    ...mailbox.path.map((segment) => `${segment}.mbox`),
    location.storeId,
    "Data",
    ...digits,
  ].join("/");
}

function messageFileCandidates(dataDirectory: string, rowId: number) {
  return [
    { path: `${dataDirectory}/Messages/${rowId}.emlx`, isPartial: false },
    { path: `${dataDirectory}/Messages/${rowId}.partial.emlx`, isPartial: true },
  ] as const;
}

/** Stats `<rowId>.emlx` or `<rowId>.partial.emlx` without reading its bytes. */
export const statMessageFile = Effect.fn("emlx.statMessageFile")(function* (
  dataDirectory: string,
  rowId: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  for (const candidate of messageFileCandidates(dataDirectory, rowId)) {
    const info = yield* fileSystem.stat(candidate.path).pipe(Effect.orElseSucceed(() => null));
    if (info !== null) {
      const result: MessageFileStat = {
        path: candidate.path,
        isPartial: candidate.isPartial,
        size: Number(info.size),
        mtimeMillis: Option.isSome(info.mtime) ? info.mtime.value.getTime() : null,
      };
      return result;
    }
  }
  return null;
});

/** Reads a message file whose path and partial flag are already known. */
export const readMessageFileAt = Effect.fn("emlx.readMessageFileAt")(function* (
  path: string,
  isPartial: boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const raw = yield* fileSystem.readFile(path).pipe(Effect.orElseSucceed(() => null));
  if (raw === null) return null;
  const file: MessageFile = { raw: rfc822Bytes(raw), isPartial };
  return file;
});

/** Reads `<rowId>.emlx`, or `<rowId>.partial.emlx` when Mail has the body but not every part. */
export const readMessageFile = Effect.fn("emlx.readMessageFile")(function* (
  dataDirectory: string,
  rowId: number,
) {
  for (const candidate of messageFileCandidates(dataDirectory, rowId)) {
    const file = yield* readMessageFileAt(candidate.path, candidate.isPartial);
    if (file !== null) return file;
  }
  return null;
});

/** An `.emlx` file is a line with the message's byte length, the message, then a plist. */
function rfc822Bytes(raw: Uint8Array): Uint8Array {
  const newline = raw.indexOf(10);
  if (newline < 0) return raw;
  const declaredLength = Number(new TextDecoder().decode(raw.subarray(0, newline)).trim());
  const start = newline + 1;
  if (!Number.isInteger(declaredLength) || declaredLength <= 0) return raw.subarray(start);
  return raw.subarray(start, Math.min(raw.length, start + declaredLength));
}

export const parseMessageBytes = Effect.fn("emlx.parseMessageBytes")(function* (raw: Uint8Array) {
  return yield* Effect.tryPromise({
    try: async () => {
      const { simpleParser } = await import("mailparser");
      return simpleParser(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength), {
        skipHtmlToText: true,
        skipTextToHtml: true,
        skipTextLinks: true,
        skipImageLinks: true,
      });
    },
    catch: (cause) => new MessageParseError({ cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: MAX_PARSE_TIME,
      orElse: () => Effect.fail(new MessageParseError({ cause: "parsing did not finish" })),
    }),
  );
});

function headerText(attachment: Attachment, name: string): string | null {
  const value = attachment.headers.get(name);
  return typeof value === "string" ? value : null;
}

function fileNameFor(attachment: Attachment, partId: string): string {
  if (attachment.filename !== undefined && attachment.filename.trim() !== "")
    return attachment.filename;
  const subtype = attachment.contentType.split("/")[1]?.split(";")[0]?.trim();
  if (subtype === undefined || subtype === "") return `part-${partId}`;
  const extension = subtype === "calendar" ? "ics" : subtype;
  return `part-${partId}.${extension}`;
}

const findDownloadedPart = Effect.fn("emlx.findDownloadedPart")(function* (
  dataDirectory: string,
  rowId: number,
  partId: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = `${dataDirectory}/Attachments/${rowId}/${partId}`;
  const entries = yield* fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  const name = entries.find((entry) => !entry.startsWith("."));
  return name === undefined ? null : `${directory}/${name}`;
});

/** Base64 lines of 76 characters plus a line break decode to 57 bytes. */
const BASE64_LINE_BYTES = 78;
const BASE64_DECODED_LINE_BYTES = 57;

/**
 * Mail records an omitted part's encoded length. The saved file gives the real size once Mail
 * downloaded the part; until then the decoded size is estimated from the encoding.
 */
const omittedPartSize = Effect.fn("emlx.omittedPartSize")(function* (
  attachment: Attachment,
  encodedLength: number,
  downloadedPath: string | null,
) {
  if (downloadedPath !== null) {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(downloadedPath).pipe(Effect.orElseSucceed(() => null));
    if (info !== null) return Number(info.size);
  }
  const encoding = headerText(attachment, "content-transfer-encoding")?.toLowerCase();
  if (encoding !== "base64") return Math.max(0, encodedLength);
  return Math.max(0, Math.floor((encodedLength * BASE64_DECODED_LINE_BYTES) / BASE64_LINE_BYTES));
});

/**
 * Whether a part is a file the message carries rather than a body it is read as: a part with no
 * file name, not marked as an attachment and of a body type, such as the AMP alternative to the
 * HTML (`text/x-amp-html`), is not a file. A calendar part stays, since an invite is read from it,
 * and so does a picture without a name.
 */
function isFilePart(attachment: Attachment): boolean {
  const hasName = attachment.filename !== undefined && attachment.filename.trim() !== "";
  if (hasName || attachment.contentDisposition === "attachment") return true;
  const type = attachment.contentType.toLowerCase();
  if (type === "text/calendar") return true;
  return !type.startsWith("text/") && !type.startsWith("multipart/");
}

/** Attachments with their bytes, or where Mail stored them, or neither when not downloaded yet. */
export const resolveAttachments = Effect.fn("emlx.resolveAttachments")(function* (
  mail: ParsedMail,
  dataDirectory: string,
  rowId: number,
) {
  const resolved: Array<ResolvedAttachment> = [];
  for (const attachment of mail.attachments) {
    if (!isFilePart(attachment)) continue;
    const partId =
      typeof attachment.partId === "string" && attachment.partId !== "" ? attachment.partId : "1";
    const omittedLength = headerText(attachment, OMITTED_PART_HEADER);
    const isOmitted = omittedLength !== null && attachment.content.length === 0;
    const downloadedPath = isOmitted
      ? yield* findDownloadedPart(dataDirectory, rowId, partId)
      : null;
    const contentId = attachment.cid ?? null;
    const size = isOmitted
      ? yield* omittedPartSize(attachment, Number(omittedLength) || 0, downloadedPath)
      : attachment.content.length;
    resolved.push({
      meta: {
        id: AttachmentId.make(partId),
        fileName: fileNameFor(attachment, partId),
        mimeType: attachment.contentType,
        size,
        isInline:
          attachment.related === true ||
          (attachment.contentDisposition === "inline" && contentId !== null),
        contentId,
        isDownloaded: !isOmitted || downloadedPath !== null,
      },
      bytes: isOmitted ? null : new Uint8Array(attachment.content),
      downloadedPath,
    });
  }
  return resolved;
});

export const parseMessageFile = Effect.fn("emlx.parseMessageFile")(function* (
  file: MessageFile,
  dataDirectory: string,
  rowId: number,
) {
  const mail = yield* parseMessageBytes(file.raw);
  const attachments = yield* resolveAttachments(mail, dataDirectory, rowId);
  const parsed: ParsedMessage = { mail, attachments };
  return parsed;
});

export const attachmentBytes = Effect.fn("emlx.attachmentBytes")(function* (
  attachment: ResolvedAttachment,
) {
  if (attachment.bytes !== null) return attachment.bytes;
  if (attachment.downloadedPath === null) return null;
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem
    .readFile(attachment.downloadedPath)
    .pipe(Effect.orElseSucceed(() => null));
});

const inlineImagesOf = Effect.fn("emlx.inlineImagesOf")(function* (
  attachments: ReadonlyArray<ResolvedAttachment>,
) {
  const images = new Map<string, string>();
  for (const attachment of attachments) {
    const contentId = attachment.meta.contentId;
    if (contentId === null || !attachment.meta.mimeType.startsWith("image/")) continue;
    if (attachment.meta.size > MAX_INLINE_IMAGE_BYTES) continue;
    const bytes = yield* attachmentBytes(attachment);
    if (bytes === null) continue;
    images.set(
      contentId,
      `data:${attachment.meta.mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
    );
  }
  const inlineImages: InlineImages = images;
  return inlineImages;
});

const describedAttachments = Effect.fn("emlx.describedAttachments")(function* (
  attachments: ReadonlyArray<ResolvedAttachment>,
) {
  const described: Array<AttachmentMeta> = [];
  for (const attachment of attachments) {
    const { meta, bytes, downloadedPath } = attachment;
    if (!meta.isDownloaded || !needsBytesToDescribe(meta)) {
      described.push(meta);
    } else if (bytes !== null) {
      described.push(withPreviewFacts(meta, bytesAccess(bytes)));
    } else if (downloadedPath !== null) {
      const fromFile = yield* Effect.sync(() =>
        withFileAccess(downloadedPath, (access) => withPreviewFacts(meta, access)),
      );
      described.push(fromFile ?? meta);
    } else {
      described.push(meta);
    }
  }
  return described;
});

const calendarPartsOf = Effect.fn("emlx.calendarPartsOf")(function* (
  attachments: ReadonlyArray<ResolvedAttachment>,
) {
  const parts: Array<CalendarPart> = [];
  for (const attachment of attachments) {
    if (!isCalendarPart(attachment.meta)) continue;
    if (attachment.meta.size > MAX_CALENDAR_PART_BYTES) continue;
    const bytes = yield* attachmentBytes(attachment);
    if (bytes !== null) parts.push({ id: attachment.meta.id, bytes });
  }
  return parts;
});

function toAddresses(
  value: AddressObject | ReadonlyArray<AddressObject> | undefined,
): ReadonlyArray<Address> {
  if (value === undefined) return [];
  const objects: ReadonlyArray<AddressObject> = Array.isArray(value)
    ? value
    : [value as AddressObject];
  const addresses: Array<Address> = [];
  const visit = (entry: EmailAddress) => {
    if (entry.group !== undefined) {
      for (const member of entry.group) visit(member);
      return;
    }
    const address = entry.address?.trim() ?? "";
    if (address === "") return;
    const name = decodeEncodedWords(entry.name).trim();
    addresses.push({ name: name === "" ? null : name, address });
  };
  for (const object of objects) {
    for (const entry of object.value) visit(entry);
  }
  return addresses;
}

/** Plain text of a message for search and snippets: its text part, or its HTML stripped. */
function plainTextOf(mail: ParsedMail): string {
  if (typeof mail.text === "string" && mail.text.trim() !== "") return mail.text;
  if (typeof mail.html === "string") return htmlToPlainText(mail.html);
  return "";
}

export const messageContent = Effect.fn("emlx.messageContent")(function* (parsed: ParsedMessage) {
  const { mail } = parsed;
  const html = typeof mail.html === "string" ? mail.html : null;
  const inlineImages =
    html === null ? new Map<string, string>() : yield* inlineImagesOf(parsed.attachments);
  const text = plainTextOf(mail);
  const references = mail.references === undefined ? [] : [mail.references].flat();
  const body: MessageBody = {
    html: html === null ? null : sanitizeMessageHtml(html, { inlineImages }),
    text: text === "" ? null : text,
    isDownloaded: true,
  };
  const replyHeaders: ReplyHeaders = {
    messageId: mail.messageId ?? null,
    inReplyTo: mail.inReplyTo ?? null,
    references,
  };
  const invite = inviteFromParts(yield* calendarPartsOf(parsed.attachments));
  return {
    to: toAddresses(mail.to),
    cc: toAddresses(mail.cc),
    bcc: toAddresses(mail.bcc),
    replyTo: toAddresses(mail.replyTo),
    replyHeaders,
    body,
    attachments: yield* describedAttachments(parsed.attachments),
    ...(invite === null ? {} : { invite }),
  };
});
