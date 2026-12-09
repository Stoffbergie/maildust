import { decodeEncodedWords } from "@maildust/shared/encodedWords";

const CR = 13;
const LF = 10;
const SPACE = 32;
const TAB = 9;
const EQUALS = 61;
const HYPHEN = 45;

const CRLF_CRLF = Buffer.from("\r\n\r\n");
const LF_LF = Buffer.from("\n\n");
const EXACT_BASE64_SCAN_LIMIT = 64 * 1024;
/** Base64 lines of 76 characters plus a line break decode to 57 bytes. */
const BASE64_LINE_BYTES = 78;
const BASE64_DECODED_LINE_BYTES = 57;
const FATAL_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Estimates decoded byte length from an encoded base64 byte length using standard 76-char lines. */
export function estimateBase64DecodedLength(encodedLength: number): number {
  return Math.max(0, Math.floor((encodedLength * BASE64_DECODED_LINE_BYTES) / BASE64_LINE_BYTES));
}

const BASE64_VALID = new Uint8Array(256);
for (let code = 65; code <= 90; code += 1) BASE64_VALID[code] = 1;
for (let code = 97; code <= 122; code += 1) BASE64_VALID[code] = 1;
for (let code = 48; code <= 57; code += 1) BASE64_VALID[code] = 1;
BASE64_VALID[43] = 1;
BASE64_VALID[47] = 1;
BASE64_VALID[45] = 1;
BASE64_VALID[95] = 1;

export interface HeaderEntry {
  readonly name: string;
  readonly value: string;
}

export interface ParsedHeadersBlock {
  readonly rawLines: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<HeaderEntry>;
}

export interface ParsedParameterHeader {
  readonly essence: string;
  readonly plain: ReadonlyMap<string, string>;
  readonly extended: ReadonlyMap<string, string>;
}

/** Splits an RFC 822 entity into header and body byte offsets. */
export function findHeaderSplit(buf: Buffer): {
  readonly headerEnd: number;
  readonly bodyStart: number;
} {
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

function decodeHeaderBytes(headerBytes: Buffer): string {
  try {
    return FATAL_UTF8.decode(headerBytes);
  } catch {
    return headerBytes.toString("latin1");
  }
}

/** Parses an RFC 822 header block into logical raw lines and unfolded name/value pairs. */
export function parseHeaderBlock(headerBytes: Buffer): ParsedHeadersBlock {
  const rawLines: Array<string> = [];
  const entries: Array<HeaderEntry> = [];
  const rawText = decodeHeaderBytes(headerBytes);
  const lines = rawText.split(/\r?\n/);

  let current = "";
  const flush = () => {
    if (current === "") return;
    rawLines.push(current);
    const colon = current.indexOf(":");
    if (colon > 0) {
      const name = current.slice(0, colon).trim().toLowerCase();
      const value = current
        .slice(colon + 1)
        .replace(/\r?\n[ \t]+/g, " ")
        .trim();
      entries.push({ name, value });
    }
    current = "";
  };

  for (const line of lines) {
    if (line === "") continue;
    const firstCode = line.charCodeAt(0);
    if ((firstCode === SPACE || firstCode === TAB) && current !== "") {
      current += `\r\n${line}`;
    } else {
      flush();
      current = line;
    }
  }
  flush();

  return { rawLines, entries };
}

function hexValue(byte: number): number {
  if (byte >= 48 && byte <= 57) return byte - 48;
  if (byte >= 65 && byte <= 70) return byte - 55;
  if (byte >= 97 && byte <= 102) return byte - 87;
  return -1;
}

function scanQuotedPrintable(input: Buffer, out: Buffer | null): number {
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
          if (out !== null) out[write] = (hi << 4) | lo;
          write += 1;
          i += 2;
          continue;
        }
      }
    }
    if (out !== null) out[write] = byte;
    write += 1;
  }
  return write;
}

export function decodeQuotedPrintable(input: Buffer): Uint8Array {
  const out = Buffer.allocUnsafe(input.length);
  const length = scanQuotedPrintable(input, out);
  return out.subarray(0, length);
}

function decodedQuotedPrintableLength(input: Buffer): number {
  return scanQuotedPrintable(input, null);
}

export function decodeBase64(input: Buffer): Uint8Array {
  return Buffer.from(input.toString("latin1"), "base64");
}

/** Decodes at most the first `maxBytes` decoded bytes from a base64 buffer without decoding the rest. */
export function decodeBase64Prefix(input: Buffer, maxBytes: number): Uint8Array {
  if (maxBytes <= 0 || input.length === 0) return new Uint8Array(0);
  const neededChars = Math.ceil(maxBytes / 3) * 4;
  const collected = Buffer.allocUnsafe(Math.min(neededChars, input.length));
  let count = 0;
  for (let i = 0; i < input.length; i += 1) {
    const byte = input[i]!;
    if (byte === EQUALS) break;
    if (BASE64_VALID[byte] === 1) {
      collected[count] = byte;
      count += 1;
      if (count === neededChars) break;
    }
  }
  if (count === 0) return new Uint8Array(0);
  const decoded = Buffer.from(collected.subarray(0, count).toString("latin1"), "base64");
  return decoded.subarray(0, Math.min(decoded.length, maxBytes));
}

function bytesFromBase64Chars(charCount: number): number {
  const remainder = charCount & 3;
  let extra = 0;
  if (remainder === 2) extra = 1;
  else if (remainder === 3) extra = 2;
  return (charCount >>> 2) * 3 + extra;
}

function exactBase64DecodedLength(input: Buffer): number {
  let count = 0;
  for (let i = 0; i < input.length; i += 1) {
    const byte = input[i]!;
    if (byte === EQUALS) break;
    count += BASE64_VALID[byte]!;
  }
  return bytesFromBase64Chars(count);
}

function isAsciiWhitespace(byte: number): boolean {
  return byte === SPACE || byte === TAB || byte === CR || byte === LF;
}

function estimateLargeBase64Size(input: Buffer): number {
  let start = 0;
  while (start < input.length && isAsciiWhitespace(input[start]!)) start += 1;
  let end = input.length;
  while (end > start && isAsciiWhitespace(input[end - 1]!)) end -= 1;
  const trimmedLength = end - start;
  if (trimmedLength <= 0) return 0;

  let padding = 0;
  if (end - 1 >= start && input[end - 1] === EQUALS) padding += 1;
  if (end - 2 >= start && input[end - 2] === EQUALS) padding += 1;

  const firstNewline = input.indexOf(LF, start);
  if (firstNewline === -1 || firstNewline >= end) {
    return bytesFromBase64Chars(Math.max(0, trimmedLength - padding));
  }

  const lineBreakBytes = firstNewline > start && input[firstNewline - 1] === CR ? 2 : 1;
  const stride = firstNewline - start + 1;
  const charsPerLine = stride - lineBreakBytes;
  const secondNewline = firstNewline + stride;
  if (charsPerLine > 0 && secondNewline < end && input[secondNewline] === LF) {
    const fullLines = Math.floor(trimmedLength / stride);
    const tailBytes = trimmedLength - fullLines * stride;
    const tailChars = Math.max(0, tailBytes - padding);
    return bytesFromBase64Chars(fullLines * charsPerLine + tailChars);
  }

  return estimateBase64DecodedLength(trimmedLength);
}

/** Exact decoded size for small or non-base64 parts, and an O(1) size for large base64 parts. */
export function estimateDecodedSize(input: Buffer, transferEncoding: string): number {
  if (transferEncoding === "base64") {
    if (input.length <= EXACT_BASE64_SCAN_LIMIT) return exactBase64DecodedLength(input);
    return estimateLargeBase64Size(input);
  }
  if (transferEncoding === "quoted-printable") {
    return decodedQuotedPrintableLength(input);
  }
  return input.length;
}

export function decodeTransferBytes(input: Buffer, transferEncoding: string): Uint8Array {
  if (transferEncoding === "base64") return decodeBase64(input);
  if (transferEncoding === "quoted-printable") return decodeQuotedPrintable(input);
  return input;
}

export function decodeTextBytes(bytes: Uint8Array, charset: string): string {
  const cleaned = charset.trim().replace(/^["']|["']$/g, "");
  try {
    return new TextDecoder(cleaned || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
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
  while (pos < buf.length && (buf[pos] === SPACE || buf[pos] === TAB)) pos += 1;
  if (pos >= buf.length) return { matched: true, isClosing, nextStart: buf.length };
  if (buf[pos] === LF) return { matched: true, isClosing, nextStart: pos + 1 };
  if (buf[pos] === CR && pos + 1 < buf.length && buf[pos + 1] === LF) {
    return { matched: true, isClosing, nextStart: pos + 2 };
  }
  return { matched: false, isClosing: false, nextStart: pos };
}

/** Yields each child entity slice of a multipart body without copying bytes. */
export function* multipartParts(body: Buffer, boundary: string): Generator<Buffer> {
  if (boundary === "") return;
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

function percentDecodeBytes(text: string): Uint8Array {
  const bytes: Array<number> = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 37 && i + 2 < text.length) {
      const hi = hexValue(text.charCodeAt(i + 1));
      const lo = hexValue(text.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    bytes.push(text.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(bytes);
}

function decodeRfc2231Value(raw: string): string {
  const firstQuote = raw.indexOf("'");
  if (firstQuote === -1) return decodeTextBytes(percentDecodeBytes(raw), "utf-8");
  const secondQuote = raw.indexOf("'", firstQuote + 1);
  if (secondQuote === -1) return decodeTextBytes(percentDecodeBytes(raw), "utf-8");
  const charset = raw.slice(0, firstQuote) || "utf-8";
  const encoded = raw.slice(secondQuote + 1);
  return decodeTextBytes(percentDecodeBytes(encoded), charset);
}

interface ContinuationPiece {
  readonly section: number;
  readonly encoded: boolean;
  readonly value: string;
}

function decodeContinuation(pieces: ReadonlyArray<ContinuationPiece>): string {
  const sorted = pieces.toSorted((left, right) => left.section - right.section);
  const first = sorted[0];
  if (first === undefined) return "";

  let charset = "utf-8";
  const bytes: Array<number> = [];
  let hasEncoded = false;

  for (let i = 0; i < sorted.length; i += 1) {
    const piece = sorted[i]!;
    let value = piece.value;
    if (i === 0 && piece.encoded) {
      hasEncoded = true;
      const firstQuote = value.indexOf("'");
      const secondQuote = firstQuote === -1 ? -1 : value.indexOf("'", firstQuote + 1);
      if (firstQuote !== -1 && secondQuote !== -1) {
        charset = value.slice(0, firstQuote) || "utf-8";
        value = value.slice(secondQuote + 1);
      }
    } else if (piece.encoded) {
      hasEncoded = true;
    }

    if (piece.encoded) {
      for (const byte of percentDecodeBytes(value)) bytes.push(byte);
    } else {
      for (let j = 0; j < value.length; j += 1) bytes.push(value.charCodeAt(j) & 0xff);
    }
  }

  if (hasEncoded) return decodeTextBytes(new Uint8Array(bytes), charset);
  return sorted.map((piece) => piece.value).join("");
}

function skipWhitespaceAndComments(text: string, start: number): number {
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      pos += 1;
      continue;
    }
    if (ch === "(") {
      let depth = 1;
      pos += 1;
      while (pos < text.length && depth > 0) {
        if (text[pos] === "\\" && pos + 1 < text.length) {
          pos += 2;
        } else if (text[pos] === "(") {
          depth += 1;
          pos += 1;
        } else if (text[pos] === ")") {
          depth -= 1;
          pos += 1;
        } else {
          pos += 1;
        }
      }
      continue;
    }
    break;
  }
  return pos;
}

/** Parses a MIME header like Content-Type or Content-Disposition, including RFC 2231 parameters. */
export function parseParameterHeader(headerValue: string): ParsedParameterHeader {
  const plain = new Map<string, string>();
  const extended = new Map<string, string>();
  const continuations = new Map<string, Array<ContinuationPiece>>();

  let pos = skipWhitespaceAndComments(headerValue, 0);
  const essenceStart = pos;
  while (pos < headerValue.length && headerValue[pos] !== ";") pos += 1;
  const essence = headerValue.slice(essenceStart, pos).trim().toLowerCase();

  while (pos < headerValue.length) {
    if (headerValue[pos] === ";") pos += 1;
    pos = skipWhitespaceAndComments(headerValue, pos);
    if (pos >= headerValue.length) break;

    const nameStart = pos;
    while (pos < headerValue.length && headerValue[pos] !== "=" && headerValue[pos] !== ";") {
      pos += 1;
    }
    const rawName = headerValue.slice(nameStart, pos).trim().toLowerCase();
    if (pos >= headerValue.length || headerValue[pos] !== "=") continue;

    pos = skipWhitespaceAndComments(headerValue, pos + 1);
    let value = "";
    if (pos < headerValue.length && headerValue[pos] === '"') {
      pos += 1;
      while (pos < headerValue.length && headerValue[pos] !== '"') {
        if (headerValue[pos] === "\\" && pos + 1 < headerValue.length) {
          value += headerValue[pos + 1]!;
          pos += 2;
        } else {
          value += headerValue[pos]!;
          pos += 1;
        }
      }
      if (pos < headerValue.length && headerValue[pos] === '"') pos += 1;
      while (pos < headerValue.length && headerValue[pos] !== ";") pos += 1;
    } else {
      const valueStart = pos;
      while (pos < headerValue.length && headerValue[pos] !== ";") pos += 1;
      value = headerValue.slice(valueStart, pos).trim();
    }

    if (rawName === "") continue;
    const continuationMatch = /^([^*]+)\*(\d+)(\*?)$/.exec(rawName);
    if (continuationMatch !== null) {
      const baseName = continuationMatch[1]!;
      const section = Number(continuationMatch[2]!);
      const encoded = continuationMatch[3] === "*";
      const list = continuations.get(baseName) ?? [];
      list.push({ section, encoded, value });
      continuations.set(baseName, list);
    } else if (rawName.endsWith("*")) {
      const baseName = rawName.slice(0, -1);
      if (!extended.has(baseName)) extended.set(baseName, decodeRfc2231Value(value));
    } else if (!plain.has(rawName)) {
      plain.set(rawName, value);
    }
  }

  for (const [baseName, pieces] of continuations) {
    if (!extended.has(baseName)) {
      const decoded = decodeContinuation(pieces);
      const anyEncoded = pieces.some((piece) => piece.encoded);
      extended.set(baseName, anyEncoded ? decoded : decodeEncodedWords(decoded));
    }
  }

  return { essence, plain, extended };
}

/** Reads a display parameter like `filename` or `name`, preferring RFC 2231 over RFC 2047. */
export function readDisplayParameter(header: ParsedParameterHeader, name: string): string | null {
  const ext = header.extended.get(name);
  if (ext !== undefined && ext !== "") return ext;
  const plain = header.plain.get(name);
  if (plain === undefined || plain === "") return null;
  return decodeEncodedWords(plain);
}
