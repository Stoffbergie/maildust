// @effect-diagnostics nodeBuiltinImport:off -- Made-up pictures and documents are compressed with zlib.
import * as NodeZlib from "node:zlib";

import { DOCUMENT_PAGE_JPEG_BASE64, ROTATED_PHOTO_JPEG_BASE64 } from "./fakePictureBytes.ts";

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "latin1");
  const typed = concat([header.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return concat([header.subarray(0, 4), typed, crc]);
}

function pngHeader(width: number, height: number): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return pngChunk("IHDR", header);
}

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type Colour = readonly [number, number, number];

export interface Scene {
  readonly sky: readonly [Colour, Colour];
  readonly ground: readonly [Colour, Colour];
  /** Where the horizon sits, as a share of the height. */
  readonly horizon: number;
  readonly sun: Colour;
}

function mix(from: Colour, to: Colour, share: number): Colour {
  return [
    from[0] + (to[0] - from[0]) * share,
    from[1] + (to[1] - from[1]) * share,
    from[2] + (to[2] - from[2]) * share,
  ];
}

/** A made-up photo: a sky, a sun and the ground, as a real PNG of the size asked for. */
export function photoPng(width: number, height: number, scene: Scene): Uint8Array {
  const rowBytes = width * 3 + 1;
  const pixels = Buffer.alloc(rowBytes * height);
  const horizon = Math.round(height * scene.horizon);
  const sunX = width * 0.22;
  const sunY = height * 0.24;
  const sunRadius = Math.min(width, height) * 0.09;
  for (let y = 0; y < height; y += 1) {
    const row = y * rowBytes;
    const isSky = y < horizon;
    const base = isSky
      ? mix(scene.sky[0], scene.sky[1], y / horizon)
      : mix(scene.ground[0], scene.ground[1], (y - horizon) / Math.max(1, height - horizon));
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      const inSun = isSky && (x - sunX) ** 2 + (y - sunY) ** 2 < sunRadius ** 2;
      const colour = inSun ? scene.sun : base;
      pixels[offset] = colour[0];
      pixels[offset + 1] = colour[1];
      pixels[offset + 2] = colour[2];
    }
  }
  const compressed = NodeZlib.deflateSync(pixels, { level: 1 });
  return concat([
    PNG_SIGNATURE,
    pngHeader(width, height),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/** A PNG whose header claims a picture far larger than any camera makes, with almost no data. */
export function enormousPng(): Uint8Array {
  const compressed = NodeZlib.deflateSync(Buffer.alloc(64));
  return concat([
    PNG_SIGNATURE,
    pngHeader(100_000, 100_000),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

export function rotatedPhotoJpeg(): Uint8Array {
  return new Uint8Array(Buffer.from(ROTATED_PHOTO_JPEG_BASE64, "base64"));
}

function pdfText(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

export interface PdfPage {
  /** The page's height in points; A4 when absent. */
  readonly height?: number;
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
  readonly rows?: ReadonlyArray<readonly [string, string]>;
  readonly total?: string;
}

function pageContent(page: PdfPage): string {
  const parts = [
    "0.184 0.435 0.722 rg 50 742 44 44 re f",
    `BT /F2 24 Tf 0.09 0.09 0.1 rg 400 755 Td (${pdfText(page.title)}) Tj ET`,
  ];
  page.lines.forEach((line, index) => {
    parts.push(`BT /F1 11 Tf 0.3 0.3 0.32 rg 50 ${700 - index * 18} Td (${pdfText(line)}) Tj ET`);
  });
  (page.rows ?? []).forEach(([label, amount], index) => {
    const y = 600 - index * 26;
    parts.push(`BT /F1 11 Tf 0.15 0.15 0.17 rg 50 ${y} Td (${pdfText(label)}) Tj ET`);
    parts.push(`BT /F1 11 Tf 0.15 0.15 0.17 rg 470 ${y} Td (${pdfText(amount)}) Tj ET`);
    parts.push(`0.85 0.85 0.83 RG 0.6 w 50 ${y - 9} m 545 ${y - 9} l S`);
  });
  if (page.total !== undefined) {
    parts.push(`BT /F1 12 Tf 0.37 0.38 0.4 rg 380 380 Td (Total) Tj ET`);
    parts.push(`BT /F2 16 Tf 0.09 0.09 0.1 rg 440 380 Td (${pdfText(page.total)}) Tj ET`);
  }
  return parts.join("\n");
}

/**
 * A real PDF, A4 pages of text drawn in the standard fonts. With `script`, its catalogue asks a
 * viewer to run JavaScript on opening, which no preview may do.
 */
export function pdfFile(
  pages: ReadonlyArray<PdfPage>,
  options: { readonly script?: string } = {},
): Uint8Array {
  const objects: Array<string> = [];
  const pageIds = pages.map((_, index) => 5 + index * 2);
  const fontRegular = 5 + pages.length * 2;
  const fontBold = fontRegular + 1;
  const openAction =
    options.script === undefined
      ? ""
      : ` /OpenAction << /S /JavaScript /JS (${pdfText(options.script)}) >> /Names << /JavaScript << /Names [(run) << /S /JavaScript /JS (${pdfText(options.script)}) >>] >> >>`;
  objects[1] = `<< /Type /Catalog /Pages 2 0 R${openAction} >>`;
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Producer (Mailbridge made-up mailbox) >>";
  objects[4] = "<< >>";
  pages.forEach((page, index) => {
    const pageId = pageIds[index] ?? 0;
    const content = pageContent(page);
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 ${page.height ?? 842}] /Contents ${pageId + 1} 0 R ` +
      `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> >>`;
    objects[pageId + 1] =
      `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
  });
  objects[fontRegular] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  objects[fontBold] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";
  let body = "%PDF-1.4\n%âãÏÓ\n";
  const offsets: Array<number> = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body, "latin1");
    body += `${id} 0 obj\n${objects[id] ?? "null"}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}

export interface ZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** A zip archive with its entries stored as they are. */
export function zipFile(entries: ReadonlyArray<ZipEntry>): Uint8Array {
  const locals: Array<Uint8Array> = [];
  const directory: Array<Uint8Array> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.bytes.length, 18);
    local.writeUInt32LE(entry.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, entry.bytes);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.bytes.length, 20);
    central.writeUInt32LE(entry.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += 30 + name.length + entry.bytes.length;
  }
  const directoryBytes = concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return concat([...locals, directoryBytes, end]);
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function xmlEscape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A minimal Word document with one paragraph per line given. */
export function docxFile(paragraphs: ReadonlyArray<string>): Uint8Array {
  const body = paragraphs
    .map(
      (paragraph) =>
        `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(paragraph)}</w:t></w:r></w:p>`,
    )
    .join("");
  return zipFile([
    {
      name: "[Content_Types].xml",
      bytes: text(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: "_rels/.rels",
      bytes: text(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: "word/document.xml",
      bytes: text(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    },
  ]);
}

/** A Pages document as Pages saves one: a package with a picture of its first page inside. */
export function pagesFile(): Uint8Array {
  return zipFile([
    { name: "Index/Document.iwa", bytes: text("made-up document archive") },
    {
      name: "preview.jpg",
      bytes: new Uint8Array(Buffer.from(DOCUMENT_PAGE_JPEG_BASE64, "base64")),
    },
  ]);
}

export function textFile(value: string): Uint8Array {
  return text(value);
}
