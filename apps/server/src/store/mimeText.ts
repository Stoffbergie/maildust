import { htmlToPlainText } from "./messageHtml.ts";

const MAX_PARTS = 128;
const MAX_DECODE_BYTES = 1_000_000;
const CR = 13;
const LF = 10;
const EQUALS = 61;
const HYPHEN = 45;

const CRLF_CRLF = Buffer.from("\r\n\r\n");
const LF_LF = Buffer.from("\n\n");

interface PartHeaders {
  readonly contentType: string;
  readonly charset: string;
  readonly boundary: string | null;
  readonly transferEncoding: string;
  readonly isAttachment: boolean;
}

function findHeaderSplit(buf: Buffer): { readonly headerEnd: number; readonly bodyStart: number } {
  if (buf.length >= 2 && buf[0] === CR && buf[1] === LF) return { headerEnd: 0, bodyStart: 2 };
  if (buf.length >= 1 && buf[0] === LF) return { headerEnd: 0, bodyStart: 1 };
  const crlf = buf.indexOf(CRLF_CRLF);
  const lf = buf.indexOf(LF_LF);
  if (crlf !== -1 && (lf === -1 || crlf < lf)) {
    return { headerEnd: crlf, bodyStart: crlf + 4 };
  }
  if (lf !== -1) {
    return { headerEnd: lf, bodyStart: lf + 2 };
  }
  return { headerEnd: buf.length, bodyStart: buf.length };
}

function readParameter(headerValue: string, paramName: string): string | null {
  const pattern = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`, "i");
  const match = pattern.exec(headerValue);
  if (match === null) return null;
  const value = match[1] ?? match[2] ?? "";
  return value === "" ? null : value;
}

function parseHeaders(headerBytes: Buffer): PartHeaders {
  const rawText = headerBytes.toString("latin1");
  const unfolded = rawText.replace(/\r?\n[ \t]+/g, " ");
  let contentTypeHeader = "";
  let transferEncoding = "";
  let dispositionHeader = "";

  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === "content-type" && contentTypeHeader === "") contentTypeHeader = value;
    else if (name === "content-transfer-encoding" && transferEncoding === "") {
      transferEncoding = value.toLowerCase();
    } else if (name === "content-disposition" && dispositionHeader === "") {
      dispositionHeader = value.toLowerCase();
    }
  }

  const essence = (contentTypeHeader.split(";")[0] ?? "").trim().toLowerCase() || "text/plain";
  const charset = readParameter(contentTypeHeader, "charset") ?? "utf-8";
  const boundary = essence.startsWith("multipart/")
    ? readParameter(contentTypeHeader, "boundary")
    : null;
  const disposition = (dispositionHeader.split(";")[0] ?? "").trim();

  return {
    contentType: essence,
    charset,
    boundary,
    transferEncoding,
    isAttachment: disposition === "attachment",
  };
}

function hexValue(byte: number): number {
  if (byte >= 48 && byte <= 57) return byte - 48;
  if (byte >= 65 && byte <= 70) return byte - 55;
  if (byte >= 97 && byte <= 102) return byte - 87;
  return -1;
}

function decodeQuotedPrintable(input: Buffer): Uint8Array {
  const out = Buffer.allocUnsafe(input.length);
  let write = 0;
  for (let i = 0; i < input.length; i += 1) {
    const byte = input[i]!;
    if (byte === EQUALS) {
      if (i + 1 < input.length && input[i + 1] === LF) {
        i += 1;
        continue;
      }
      if (i + 2 < input.length && input[i + 1] === CR && input[i + 2] === LF) {
        i += 2;
        continue;
      }
      if (i + 2 < input.length) {
        const hi = hexValue(input[i + 1]!);
        const lo = hexValue(input[i + 2]!);
        if (hi >= 0 && lo >= 0) {
          out[write] = (hi << 4) | lo;
          write += 1;
          i += 2;
          continue;
        }
      }
    }
    out[write] = byte;
    write += 1;
  }
  return out.subarray(0, write);
}

function decodeBase64(input: Buffer): Uint8Array {
  const ascii = input.toString("latin1").replace(/\s+/g, "");
  return Buffer.from(ascii, "base64");
}

function decodeTextBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function decodePartText(body: Buffer, headers: PartHeaders): string {
  const encoded = body.subarray(0, MAX_DECODE_BYTES);
  let decoded: Uint8Array;
  if (headers.transferEncoding === "base64") {
    decoded = decodeBase64(encoded);
  } else if (headers.transferEncoding === "quoted-printable") {
    decoded = decodeQuotedPrintable(encoded);
  } else {
    decoded = encoded;
  }
  return decodeTextBytes(decoded, headers.charset);
}

function isLineStart(buf: Buffer, index: number): boolean {
  return index === 0 || buf[index - 1] === LF;
}

function readBoundaryTrailer(
  buf: Buffer,
  afterBoundary: number,
): {
  readonly matched: boolean;
  readonly isClosing: boolean;
  readonly nextStart: number;
} {
  let pos = afterBoundary;
  let isClosing = false;
  if (pos + 1 < buf.length && buf[pos] === HYPHEN && buf[pos + 1] === HYPHEN) {
    isClosing = true;
    pos += 2;
  }
  while (pos < buf.length && (buf[pos] === 32 || buf[pos] === 9)) pos += 1;
  if (pos >= buf.length) return { matched: true, isClosing, nextStart: buf.length };
  if (buf[pos] === LF) return { matched: true, isClosing, nextStart: pos + 1 };
  if (buf[pos] === CR && pos + 1 < buf.length && buf[pos + 1] === LF) {
    return { matched: true, isClosing, nextStart: pos + 2 };
  }
  return { matched: false, isClosing: false, nextStart: pos };
}

function* multipartParts(body: Buffer, boundary: string): Generator<Buffer> {
  const marker = Buffer.from(`--${boundary}`, "latin1");
  let searchFrom = 0;
  let partStart = -1;

  while (searchFrom <= body.length) {
    const found = body.indexOf(marker, searchFrom);
    if (found === -1) break;
    if (!isLineStart(body, found)) {
      searchFrom = found + 1;
      continue;
    }
    const trailer = readBoundaryTrailer(body, found + marker.length);
    if (!trailer.matched) {
      searchFrom = found + 1;
      continue;
    }
    if (partStart !== -1) {
      let partEnd = found;
      if (partEnd > partStart && body[partEnd - 1] === LF) partEnd -= 1;
      if (partEnd > partStart && body[partEnd - 1] === CR) partEnd -= 1;
      yield body.subarray(partStart, partEnd);
    }
    if (trailer.isClosing) return;
    partStart = trailer.nextStart;
    searchFrom = trailer.nextStart;
  }

  if (partStart !== -1) yield body.subarray(partStart);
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
