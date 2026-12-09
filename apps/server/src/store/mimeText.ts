import { htmlToPlainText } from "./messageHtml.ts";
import {
  decodeTextBytes,
  decodeTransferBytes,
  findHeaderSplit,
  multipartParts,
  parseHeaderBlock,
  parseParameterHeader,
} from "./mimePrimitives.ts";

const MAX_PARTS = 128;
const MAX_DECODE_BYTES = 1_000_000;

interface PartHeaders {
  readonly contentType: string;
  readonly charset: string;
  readonly boundary: string | null;
  readonly transferEncoding: string;
  readonly isAttachment: boolean;
}

function parseHeaders(headerBytes: Buffer): PartHeaders {
  const { entries } = parseHeaderBlock(headerBytes);
  let contentTypeHeader = "";
  let transferEncoding = "";
  let dispositionHeader = "";

  for (const entry of entries) {
    if (entry.name === "content-type" && contentTypeHeader === "") contentTypeHeader = entry.value;
    else if (entry.name === "content-transfer-encoding" && transferEncoding === "") {
      transferEncoding = entry.value.toLowerCase();
    } else if (entry.name === "content-disposition" && dispositionHeader === "") {
      dispositionHeader = entry.value.toLowerCase();
    }
  }

  const parsedType = parseParameterHeader(contentTypeHeader);
  const essence = parsedType.essence || "text/plain";
  const charset = parsedType.plain.get("charset") ?? "utf-8";
  const boundary = essence.startsWith("multipart/")
    ? (parsedType.plain.get("boundary") ?? null)
    : null;
  const disposition = (dispositionHeader.split(";")[0] ?? "").trim();

  return {
    contentType: essence,
    charset,
    boundary: boundary === "" ? null : boundary,
    transferEncoding,
    isAttachment: disposition === "attachment",
  };
}

function decodePartText(body: Buffer, headers: PartHeaders): string {
  const encoded = body.subarray(0, MAX_DECODE_BYTES);
  const decoded = decodeTransferBytes(encoded, headers.transferEncoding);
  return decodeTextBytes(decoded, headers.charset);
}

interface ExtractedText {
  readonly plain: Array<string>;
  readonly html: Array<string>;
  partsSeen: number;
}

function extractParts(entity: Buffer, state: ExtractedText): void {
  if (state.partsSeen >= MAX_PARTS) return;
  state.partsSeen += 1;

  const { headerEnd, bodyStart } = findHeaderSplit(entity);
  const headers = parseHeaders(entity.subarray(0, headerEnd));
  if (headers.isAttachment) return;

  const body = entity.subarray(bodyStart);

  if (headers.contentType === "text/plain") {
    const text = decodePartText(body, headers);
    if (text.trim() !== "") state.plain.push(text);
    return;
  }

  if (headers.contentType === "text/html") {
    const html = decodePartText(body, headers);
    if (html.trim() !== "") state.html.push(html);
    return;
  }

  if (headers.boundary === null) return;

  const isAlternative = headers.contentType === "multipart/alternative";
  for (const part of multipartParts(body, headers.boundary)) {
    const plainBefore = state.plain.length;
    extractParts(part, state);
    if (isAlternative && state.plain.length > plainBefore) return;
    if (state.partsSeen >= MAX_PARTS) return;
  }
}

/**
 * Extracts searchable plain text directly from RFC 822 bytes without decoding binary attachments.
 * Prefers inline `text/plain` parts, falling back to `text/html` converted to plain text.
 */
export function extractSearchableText(raw: Uint8Array): string {
  const buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const state: ExtractedText = { plain: [], html: [], partsSeen: 0 };
  extractParts(buffer, state);
  if (state.plain.length > 0) return state.plain.join("\n");
  if (state.html.length > 0) return htmlToPlainText(state.html.join("\n"));
  return "";
}
