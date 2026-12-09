import type { Address } from "@maildust/contracts";
import { decodeEncodedWords } from "@maildust/shared/encodedWords";
import { mimeTypeFor } from "@maildust/shared/mimeTypes";

import { bytesAccess, type RandomAccess } from "../attachmentPreview/randomAccess.ts";
import {
  decodeBase64Prefix,
  decodeTextBytes,
  decodeTransferBytes,
  estimateDecodedSize,
  findHeaderSplit,
  multipartParts,
  parseHeaderBlock,
  parseParameterHeader,
  readDisplayParameter,
  type HeaderEntry,
  type ParsedHeadersBlock,
} from "./mimePrimitives.ts";

const MAX_PARTS = 512;
const SMALL_SLICE_COPY_LIMIT = 64 * 1024;
const OMITTED_PART_HEADER = "x-apple-content-length";
const INLINE_TEXT_TYPES = new Set(["text/plain", "text/html", "message/delivery-status"]);

/** A MIME attachment whose raw transfer-encoded slice is decoded lazily on demand. */
export interface MimeAttachment {
  readonly partId: string | null;
  readonly filename: string | null;
  readonly contentType: string;
  readonly contentDisposition: string | null;
  readonly cid: string | null;
  readonly related: boolean;
  readonly transferEncoding: string;
  readonly omittedContentLength: number | null;
  readonly estimatedSize: number;
  readonly rawBody: Buffer;
}

export type AttachmentSourceContent =
  | { readonly _tag: "raw"; readonly body: Buffer; readonly transferEncoding: string }
  | { readonly _tag: "decoded"; readonly bytes: Uint8Array };

/** Mutable lazy holder for an inline MIME part's bytes; flips from raw slice to decoded once. */
export interface LazyAttachmentSource {
  content: AttachmentSourceContent;
  readonly estimatedSize: number;
}

/** Parsed RFC 822 / MIME message with decoded text bodies and lazy attachments. */
export interface ParsedMimeMail {
  readonly headerLines: ReadonlyArray<string>;
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
  readonly replyTo: ReadonlyArray<Address>;
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: ReadonlyArray<string>;
  readonly text: string | null;
  readonly html: string | null;
  readonly attachments: ReadonlyArray<MimeAttachment>;
}

function detectMimeType(contentType: string, filename: string | null): string {
  if (contentType !== "application/octet-stream" || filename === null) return contentType;
  return mimeTypeFor(filename);
}

function formatMessageId(raw: string): string | null {
  const decoded = decodeEncodedWords(raw).trim();
  if (decoded === "") return null;
  let value = decoded;
  if (!value.startsWith("<")) value = `<${value}`;
  if (!value.endsWith(">")) value = `${value}>`;
  return value;
}

function parseReferences(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const result: Array<string> = [];
  for (const raw of values) {
    const decoded = decodeEncodedWords(raw).trim();
    if (decoded === "") continue;
    for (const token of decoded.split(/\s+/)) {
      const formatted = formatMessageId(token);
      if (formatted !== null) result.push(formatted);
    }
  }
  return result;
}

type AddressToken =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "quoted"; readonly value: string }
  | { readonly kind: "comment"; readonly value: string }
  | { readonly kind: "angle"; readonly value: string }
  | { readonly kind: "delimiter" }
  | { readonly kind: "colon" };

function tokenizeAddressHeader(input: string): ReadonlyArray<AddressToken> {
  const tokens: Array<AddressToken> = [];
  let text = "";
  const flushText = () => {
    if (text !== "") {
      tokens.push({ kind: "text", value: text });
      text = "";
    }
  };

  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '"') {
      flushText();
      i += 1;
      let quoted = "";
      while (i < input.length && input[i] !== '"') {
        if (input[i] === "\\" && i + 1 < input.length) {
          quoted += input[i + 1]!;
          i += 2;
        } else {
          quoted += input[i]!;
          i += 1;
        }
      }
      if (i < input.length && input[i] === '"') i += 1;
      tokens.push({ kind: "quoted", value: quoted });
    } else if (ch === "(") {
      flushText();
      i += 1;
      let depth = 1;
      let comment = "";
      while (i < input.length && depth > 0) {
        if (input[i] === "\\" && i + 1 < input.length) {
          comment += input[i + 1]!;
          i += 2;
        } else if (input[i] === "(") {
          depth += 1;
          comment += "(";
          i += 1;
        } else if (input[i] === ")") {
          depth -= 1;
          if (depth > 0) comment += ")";
          i += 1;
        } else {
          comment += input[i]!;
          i += 1;
        }
      }
      const trimmed = comment.trim();
      if (trimmed !== "") tokens.push({ kind: "comment", value: trimmed });
    } else if (ch === "<") {
      flushText();
      i += 1;
      const start = i;
      while (i < input.length && input[i] !== ">") i += 1;
      const inside = input.slice(start, i).trim();
      if (i < input.length && input[i] === ">") i += 1;
      tokens.push({ kind: "angle", value: inside });
    } else if (ch === "," || ch === ";") {
      flushText();
      tokens.push({ kind: "delimiter" });
      i += 1;
    } else if (ch === ":") {
      flushText();
      tokens.push({ kind: "colon" });
      i += 1;
    } else {
      text += ch;
      i += 1;
    }
  }
  flushText();
  return tokens;
}

function addressFromTokens(tokens: ReadonlyArray<AddressToken>): Address | null {
  let angleAddress: string | null = null;
  let textParts = "";
  let firstComment = "";

  for (const token of tokens) {
    if (token.kind === "angle") {
      if (angleAddress === null) angleAddress = token.value;
    } else if (token.kind === "text" || token.kind === "quoted") {
      textParts += token.value;
    } else if (token.kind === "comment" && firstComment === "") {
      firstComment = token.value;
    }
  }

  const rawAddress = (angleAddress ?? textParts).trim();
  if (rawAddress === "" || !rawAddress.includes("@")) return null;
  const rawName = angleAddress !== null ? textParts.trim() || firstComment : firstComment;
  const decodedName = decodeEncodedWords(rawName).trim();
  return { name: decodedName === "" ? null : decodedName, address: rawAddress };
}

/** Parses RFC 5322 address list headers (including display names, comments and groups). */
export function parseAddressList(values: ReadonlyArray<string>): ReadonlyArray<Address> {
  const result: Array<Address> = [];
  for (const headerValue of values) {
    let segment: Array<AddressToken> = [];
    const flushSegment = () => {
      if (segment.length === 0) return;
      const address = addressFromTokens(segment);
      if (address !== null) result.push(address);
      segment = [];
    };
    for (const token of tokenizeAddressHeader(headerValue)) {
      if (token.kind === "delimiter") {
        flushSegment();
      } else if (token.kind === "colon") {
        segment = [];
      } else {
        segment.push(token);
      }
    }
    flushSegment();
  }
  return result;
}

const GREATER_THAN = 62;

function quoteDepthOf(line: string): number {
  let depth = 0;
  while (line.charCodeAt(depth) === GREATER_THAN) depth += 1;
  return depth;
}

function unflowText(text: string, delSp: boolean): string {
  const lines = text.split("\n");
  const paragraphs: Array<string> = [];
  let pieces: Array<string> = [];
  let piecesLength = 0;
  let depth = 0;
  let prefix = "";

  const pushPiece = (piece: string) => {
    if (piece === "") return;
    pieces.push(piece);
    piecesLength += piece.length;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const lineDepth = quoteDepthOf(line);
    const hasQuoteStuffing = lineDepth > 0 && line[lineDepth] === " ";
    const prefixLength = hasQuoteStuffing ? lineDepth + 1 : lineDepth;
    const content = line.slice(prefixLength);
    const lastPiece = pieces.at(-1) ?? "";
    const isSignatureSeparator = piecesLength === 3 && pieces.join("") === "-- ";
    const isSoftBreak = lineDepth === depth && lastPiece.endsWith(" ") && !isSignatureSeparator;

    if (!isSoftBreak) {
      if (index > 0) paragraphs.push(prefix + pieces.join(""));
      pieces = [];
      piecesLength = 0;
      depth = lineDepth;
      prefix = line.slice(0, prefixLength);
      pushPiece(content);
    } else if (delSp) {
      pieces.pop();
      piecesLength -= lastPiece.length;
      pushPiece(lastPiece.slice(0, -1));
      pushPiece(content);
    } else if (lineDepth > 0) {
      pushPiece(content);
    } else {
      pushPiece(content.startsWith(" ") ? content.slice(1) : content);
    }
  }
  if (piecesLength > 0 || prefix !== "") paragraphs.push(prefix + pieces.join(""));
  return paragraphs.join("\n").replace(/^ /gm, "");
}

function detachSmallSlice(slice: Buffer): Buffer {
  if (slice.length <= SMALL_SLICE_COPY_LIMIT && slice.buffer.byteLength > slice.length * 4) {
    return Buffer.from(slice);
  }
  return slice;
}

function splitEntity(entity: Buffer): {
  readonly headerBlock: ParsedHeadersBlock;
  readonly body: Buffer;
} {
  const { headerEnd, bodyStart } = findHeaderSplit(entity);
  return {
    headerBlock: parseHeaderBlock(entity.subarray(0, headerEnd)),
    body: entity.subarray(bodyStart),
  };
}

interface WalkState {
  readonly textParts: Array<string>;
  readonly htmlParts: Array<string>;
  readonly attachments: Array<MimeAttachment>;
  partsSeen: number;
}

function walkEntity(
  entries: ReadonlyArray<HeaderEntry>,
  body: Buffer,
  partPath: ReadonlyArray<number>,
  inRelated: boolean,
  state: WalkState,
): void {
  if (state.partsSeen >= MAX_PARTS) return;
  state.partsSeen += 1;

  let contentTypeRaw = "";
  let dispositionRaw = "";
  let transferEncoding = "";
  let contentIdRaw: string | null = null;
  let omittedLengthRaw: string | null = null;

  for (const entry of entries) {
    if (entry.name === "content-type" && contentTypeRaw === "") {
      contentTypeRaw = entry.value;
    } else if (entry.name === "content-disposition" && dispositionRaw === "") {
      dispositionRaw = entry.value;
    } else if (entry.name === "content-transfer-encoding" && transferEncoding === "") {
      transferEncoding = entry.value.toLowerCase();
    } else if (entry.name === "content-id" && contentIdRaw === null) {
      contentIdRaw = entry.value;
    } else if (entry.name === OMITTED_PART_HEADER && omittedLengthRaw === null) {
      omittedLengthRaw = entry.value;
    }
  }

  const parsedType = parseParameterHeader(contentTypeRaw);
  const contentType = parsedType.essence || "text/plain";
  const parsedDisposition = parseParameterHeader(dispositionRaw);
  const rawDisposition = parsedDisposition.essence;

  if (contentType.startsWith("multipart/")) {
    const boundary = parsedType.plain.get("boundary") ?? "";
    if (boundary !== "") {
      const childInRelated = inRelated || contentType === "multipart/related";
      let childIndex = 0;
      for (const child of multipartParts(body, boundary)) {
        childIndex += 1;
        const split = splitEntity(child);
        walkEntity(
          split.headerBlock.entries,
          split.body,
          [...partPath, childIndex],
          childInRelated,
          state,
        );
        if (state.partsSeen >= MAX_PARTS) break;
      }
    }
    return;
  }

  let declaredDisposition: string | null = null;
  if (rawDisposition !== "") {
    declaredDisposition = rawDisposition === "inline" ? "inline" : "attachment";
  }
  const isTextType = INLINE_TEXT_TYPES.has(contentType);
  const isAttachment =
    !isTextType || (declaredDisposition !== null && declaredDisposition !== "inline");

  if (!isAttachment) {
    const charset = parsedType.plain.get("charset") ?? "utf-8";
    let decoded = decodeTextBytes(decodeTransferBytes(body, transferEncoding), charset).replace(
      /\r\n/g,
      "\n",
    );
    if (
      contentType === "text/plain" &&
      (parsedType.plain.get("format") ?? "").toLowerCase() === "flowed"
    ) {
      const delSp = (parsedType.plain.get("delsp") ?? "").toLowerCase() === "yes";
      decoded = unflowText(decoded, delSp);
    }
    if (decoded !== "") {
      if (contentType === "text/html") {
        state.htmlParts.push(decoded);
      } else {
        state.textParts.push(decoded);
      }
    }
    return;
  }

  const filename =
    readDisplayParameter(parsedDisposition, "filename") ??
    readDisplayParameter(parsedType, "name") ??
    null;
  const resolvedType = detectMimeType(contentType, filename);
  const cid =
    contentIdRaw === null ? null : contentIdRaw.trim().replace(/^<|>$/g, "").trim() || null;
  let omittedContentLength: number | null = null;
  if (omittedLengthRaw !== null) {
    const parsedOmitted = Number(omittedLengthRaw);
    omittedContentLength = Number.isFinite(parsedOmitted) ? parsedOmitted : 0;
  }
  const partId = partPath.length === 0 ? null : partPath.join(".");
  const rawBody = detachSmallSlice(body);
  const estimatedSize = estimateDecodedSize(rawBody, transferEncoding);

  state.attachments.push({
    partId,
    filename,
    contentType: resolvedType,
    contentDisposition: declaredDisposition,
    cid,
    related: inRelated && cid !== null,
    transferEncoding,
    omittedContentLength,
    estimatedSize,
    rawBody,
  });
}

/** Parses RFC 822 bytes into headers, text/html bodies and lazy attachments without decoding files. */
export function parseMimeMessage(raw: Uint8Array): ParsedMimeMail {
  const buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const { headerBlock, body } = splitEntity(buffer);

  const toValues: Array<string> = [];
  const ccValues: Array<string> = [];
  const bccValues: Array<string> = [];
  let replyToValue: string | null = null;
  let messageIdValue: string | null = null;
  let inReplyToValue: string | null = null;
  const referenceValues: Array<string> = [];

  for (const entry of headerBlock.entries) {
    switch (entry.name) {
      case "to":
        toValues.push(entry.value);
        break;
      case "cc":
        ccValues.push(entry.value);
        break;
      case "bcc":
        bccValues.push(entry.value);
        break;
      case "reply-to":
        if (replyToValue === null) replyToValue = entry.value;
        break;
      case "message-id":
        if (messageIdValue === null) messageIdValue = entry.value;
        break;
      case "in-reply-to":
        if (inReplyToValue === null) inReplyToValue = entry.value;
        break;
      case "references":
        referenceValues.push(entry.value);
        break;
    }
  }

  const state: WalkState = {
    textParts: [],
    htmlParts: [],
    attachments: [],
    partsSeen: 0,
  };
  walkEntity(headerBlock.entries, body, [], false, state);

  return {
    headerLines: headerBlock.rawLines,
    to: parseAddressList(toValues),
    cc: parseAddressList(ccValues),
    bcc: parseAddressList(bccValues),
    replyTo: replyToValue === null ? [] : parseAddressList([replyToValue]),
    messageId: messageIdValue === null ? null : formatMessageId(messageIdValue),
    inReplyTo: inReplyToValue === null ? null : formatMessageId(inReplyToValue),
    references: parseReferences(referenceValues),
    text: state.textParts.length > 0 ? state.textParts.join("\n") : null,
    html: state.htmlParts.length > 0 ? state.htmlParts.join("<br/>\n") : null,
    attachments: state.attachments,
  };
}

/** Decodes a lazy attachment's full transfer-encoded bytes. */
export function decodeMimeAttachment(attachment: MimeAttachment): Uint8Array {
  return decodeTransferBytes(attachment.rawBody, attachment.transferEncoding);
}

/** Decodes and memoizes a `LazyAttachmentSource`, dropping the raw slice once decoded. */
export function decodeLazySource(source: LazyAttachmentSource): Uint8Array {
  if (source.content._tag === "decoded") return source.content.bytes;
  const bytes = decodeTransferBytes(source.content.body, source.content.transferEncoding);
  source.content = { _tag: "decoded", bytes };
  return bytes;
}

/**
 * Random-access reader over a `LazyAttachmentSource`: prefix reads on base64 decode only the
 * requested head bytes instead of decoding the entire file, while tail reads decode once.
 */
export function lazyAttachmentAccess(source: LazyAttachmentSource): RandomAccess {
  if (source.content._tag === "decoded") return bytesAccess(source.content.bytes);
  if (
    source.content.transferEncoding !== "base64" &&
    source.content.transferEncoding !== "quoted-printable"
  ) {
    return bytesAccess(source.content.body);
  }
  return {
    get size() {
      return source.content._tag === "decoded" ? source.content.bytes.length : source.estimatedSize;
    },
    read: (offset, length) => {
      if (
        source.content._tag === "raw" &&
        source.content.transferEncoding === "base64" &&
        offset === 0 &&
        length < source.estimatedSize
      ) {
        return decodeBase64Prefix(source.content.body, length);
      }
      const bytes = decodeLazySource(source);
      const start = Math.max(0, Math.min(offset, bytes.length));
      return bytes.subarray(start, Math.min(bytes.length, start + Math.max(0, length)));
    },
  };
}
