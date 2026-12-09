import {
  AttachmentId,
  type AttachmentMeta,
  type MessageBody,
  type ReplyHeaders,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { needsBytesToDescribe, withPreviewFacts } from "../attachmentPreview/previewFacts.ts";
import { withFileAccess } from "../attachmentPreview/randomAccess.ts";
import {
  type CalendarPart,
  MAX_CALENDAR_PART_BYTES,
  inviteFromParts,
  isCalendarPart,
} from "../invites/calendarInvite.ts";
import type { CatalogMailbox } from "./mailboxCatalog.ts";
import type { MailStoreLocation } from "./MailStoreDatabase.ts";
import { htmlToPlainText, sanitizeMessageHtml, type InlineImages } from "./messageHtml.ts";
import {
  decodeLazySource,
  lazyAttachmentAccess,
  parseMimeMessage,
  type LazyAttachmentSource,
  type MimeAttachment,
  type ParsedMimeMail,
} from "./mimeMessage.ts";
import { estimateBase64DecodedLength } from "./mimePrimitives.ts";

const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;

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
  /** The part's lazy MIME slice or decoded bytes when the message file carries them. */
  readonly source: LazyAttachmentSource | null;
  /** Where Mail saved the part when it downloaded it apart from a partial message file. */
  readonly downloadedPath: string | null;
}

export type ParsedMessageMail = Omit<ParsedMimeMail, "attachments">;

export interface ParsedMessage {
  readonly mail: ParsedMessageMail;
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
  return yield* Effect.try({
    try: () => parseMimeMessage(raw),
    catch: (cause) => new MessageParseError({ cause }),
  });
});

function fileNameFor(attachment: MimeAttachment, partId: string): string {
  if (attachment.filename !== null && attachment.filename.trim() !== "") return attachment.filename;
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

/**
 * Mail records an omitted part's encoded length. The saved file gives the real size once Mail
 * downloaded the part; until then the decoded size is estimated from the encoding.
 */
const omittedPartSize = Effect.fn("emlx.omittedPartSize")(function* (
  attachment: MimeAttachment,
  encodedLength: number,
  downloadedPath: string | null,
) {
  if (downloadedPath !== null) {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(downloadedPath).pipe(Effect.orElseSucceed(() => null));
    if (info !== null) return Number(info.size);
  }
  if (attachment.transferEncoding !== "base64") return Math.max(0, encodedLength);
  return estimateBase64DecodedLength(encodedLength);
});

/**
 * Whether a part is a file the message carries rather than a body it is read as: a part with no
 * file name, not marked as an attachment and of a body type, such as the AMP alternative to the
 * HTML (`text/x-amp-html`), is not a file. A calendar part stays, since an invite is read from it,
 * and so does a picture without a name.
 */
function isFilePart(attachment: MimeAttachment): boolean {
  const hasName = attachment.filename !== null && attachment.filename.trim() !== "";
  if (hasName || attachment.contentDisposition === "attachment") return true;
  const type = attachment.contentType.toLowerCase();
  if (type === "text/calendar") return true;
  return !type.startsWith("text/") && !type.startsWith("multipart/");
}

/** Attachments with their lazy MIME slice, or where Mail stored them, or neither when not downloaded yet. */
export const resolveAttachments = Effect.fn("emlx.resolveAttachments")(function* (
  mail: ParsedMimeMail,
  dataDirectory: string,
  rowId: number,
) {
  const resolved: Array<ResolvedAttachment> = [];
  for (const attachment of mail.attachments) {
    if (!isFilePart(attachment)) continue;
    const partId = attachment.partId !== null && attachment.partId !== "" ? attachment.partId : "1";
    const isOmitted = attachment.omittedContentLength !== null && attachment.estimatedSize === 0;
    const downloadedPath = isOmitted
      ? yield* findDownloadedPart(dataDirectory, rowId, partId)
      : null;
    const contentId = attachment.cid;
    const size = isOmitted
      ? yield* omittedPartSize(attachment, attachment.omittedContentLength ?? 0, downloadedPath)
      : attachment.estimatedSize;
    resolved.push({
      meta: {
        id: AttachmentId.make(partId),
        fileName: fileNameFor(attachment, partId),
        mimeType: attachment.contentType,
        size,
        isInline:
          attachment.related || (attachment.contentDisposition === "inline" && contentId !== null),
        contentId,
        isDownloaded: !isOmitted || downloadedPath !== null,
      },
      source: isOmitted
        ? null
        : {
            content: {
              _tag: "raw",
              body: attachment.rawBody,
              transferEncoding: attachment.transferEncoding,
            },
            estimatedSize: attachment.estimatedSize,
          },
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
  const parsedMail = yield* parseMessageBytes(file.raw);
  const attachments = yield* resolveAttachments(parsedMail, dataDirectory, rowId);
  const { attachments: _dropped, ...mail } = parsedMail;
  const parsed: ParsedMessage = { mail, attachments };
  return parsed;
});

export const attachmentBytes = Effect.fn("emlx.attachmentBytes")(function* (
  attachment: ResolvedAttachment,
) {
  if (attachment.source !== null) return decodeLazySource(attachment.source);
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
    const { meta, source, downloadedPath } = attachment;
    if (!meta.isDownloaded || !needsBytesToDescribe(meta)) {
      described.push(meta);
    } else if (source !== null) {
      described.push(withPreviewFacts(meta, lazyAttachmentAccess(source)));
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

/** Plain text of a message for search and snippets: its text part, or its HTML stripped. */
function plainTextOf(mail: ParsedMessageMail): string {
  if (mail.text !== null && mail.text.trim() !== "") return mail.text;
  if (mail.html !== null) return htmlToPlainText(mail.html);
  return "";
}

export const messageContent = Effect.fn("emlx.messageContent")(function* (parsed: ParsedMessage) {
  const { mail } = parsed;
  const html = mail.html;
  const inlineImages =
    html === null ? new Map<string, string>() : yield* inlineImagesOf(parsed.attachments);
  const text = plainTextOf(mail);
  const body: MessageBody = {
    html: html === null ? null : sanitizeMessageHtml(html, { inlineImages }),
    text: text === "" ? null : text,
    isDownloaded: true,
  };
  const replyHeaders: ReplyHeaders = {
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
  };
  const invite = inviteFromParts(yield* calendarPartsOf(parsed.attachments));
  return {
    to: mail.to,
    cc: mail.cc,
    bcc: mail.bcc,
    replyTo: mail.replyTo,
    replyHeaders,
    body,
    attachments: yield* describedAttachments(parsed.attachments),
    ...(invite === null ? {} : { invite }),
  };
});
