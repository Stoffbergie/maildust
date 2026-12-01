// @effect-diagnostics nodeBuiltinImport:off -- Facts about large files are remembered by a hash of their bytes.
import * as NodeCrypto from "node:crypto";

import type { AttachmentMeta, AttachmentPreview } from "@mailbridge/contracts";

import { attachmentKindOf } from "./attachmentKind.ts";
import { packagePicture } from "./packagePicture.ts";
import { isPdfFile, pdfPageCount } from "./pdfPageCount.ts";
import { MAX_PICTURE_SIDE, isKnownPicture, pictureSizeOf } from "./pictureSize.ts";
import { firstLinesOf, looksLikeText } from "./textLines.ts";

const REMEMBERED_FACTS = 1_000;
const FINGERPRINT_BYTES = 64 * 1024;
const SVG_HEAD_BYTES = 4096;

const remembered = new Map<string, AttachmentPreview | null>();

function fingerprint(bytes: Uint8Array): string {
  return NodeCrypto.createHash("sha256")
    .update(bytes.subarray(0, FINGERPRINT_BYTES))
    .update(String(bytes.length))
    .update(bytes.subarray(Math.max(0, bytes.length - FINGERPRINT_BYTES)))
    .digest("hex");
}

function rememberedOr(
  bytes: Uint8Array,
  work: () => AttachmentPreview | null,
): AttachmentPreview | null {
  const key = fingerprint(bytes);
  const known = remembered.get(key);
  if (known !== undefined) return known;
  const facts = work();
  remembered.set(key, facts);
  if (remembered.size > REMEMBERED_FACTS) {
    const oldest = remembered.keys().next();
    if (oldest.done !== true) remembered.delete(oldest.value);
  }
  return facts;
}

function withinLimits(
  width: number,
  height: number,
): { readonly width: number; readonly height: number } | null {
  const rounded = {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
  if (rounded.width > MAX_PICTURE_SIDE || rounded.height > MAX_PICTURE_SIDE) return null;
  return rounded;
}

function svgSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  const head = new TextDecoder().decode(bytes.subarray(0, SVG_HEAD_BYTES));
  const tag = /<svg\b[^>]*>/i.exec(head)?.[0];
  if (tag === undefined) return null;
  const width = Number(/\swidth\s*=\s*["']?\s*([\d.]+)\s*(px)?["'\s>]/i.exec(tag)?.[1]);
  const height = Number(/\sheight\s*=\s*["']?\s*([\d.]+)\s*(px)?["'\s>]/i.exec(tag)?.[1]);
  if (width > 0 && height > 0) return withinLimits(width, height);
  const viewBox = /\sviewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(
    tag,
  );
  const boxWidth = Number(viewBox?.[1]);
  const boxHeight = Number(viewBox?.[2]);
  if (boxWidth > 0 && boxHeight > 0) return withinLimits(boxWidth, boxHeight);
  return null;
}

function picturePreview(bytes: Uint8Array): AttachmentPreview | null {
  if (!isKnownPicture(bytes)) return null;
  const size = pictureSizeOf(bytes);
  switch (size._tag) {
    case "known":
      return { _tag: "picture", width: size.size.width, height: size.size.height };
    case "unknown":
      return { _tag: "picture", width: null, height: null };
    case "tooLarge":
      return null;
  }
}

function documentPicture(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null {
  const picture = packagePicture(bytes);
  if (picture === null) return null;
  const size = pictureSizeOf(picture);
  return size._tag === "known" ? size.size : null;
}

/**
 * What the app can show of an attachment, from its bytes: a picture and its size, a PDF and its
 * page count, the first lines of text, or a document and whether it carries a picture of its
 * first page. Nothing for a file the app cannot show, or one Mail has not downloaded.
 */
export function previewFactsOf(
  meta: Pick<AttachmentMeta, "fileName" | "mimeType">,
  bytes: Uint8Array | null,
): AttachmentPreview | null {
  if (bytes === null || bytes.length === 0) return null;
  const kind = attachmentKindOf(meta.fileName, meta.mimeType);
  switch (kind._tag) {
    case "picture":
      return picturePreview(bytes);
    case "svg": {
      const size = svgSize(bytes);
      return { _tag: "picture", width: size?.width ?? null, height: size?.height ?? null };
    }
    case "pdf":
      if (!isPdfFile(bytes)) return null;
      return rememberedOr(bytes, () => ({ _tag: "pdf", pageCount: pdfPageCount(bytes) }));
    case "text":
      if (!looksLikeText(bytes)) return null;
      return { _tag: "text", format: kind.format, firstLines: firstLinesOf(bytes) };
    case "document": {
      const { document } = kind;
      return rememberedOr(bytes, () => ({
        _tag: "document",
        label: document.label,
        picture: document.isPackage ? documentPicture(bytes) : null,
        hasText: document.hasText,
      }));
    }
    case "other":
      return null;
  }
}

/** The attachment with what the app can show of it. */
export function withPreviewFacts<Meta extends AttachmentMeta>(
  meta: Meta,
  bytes: Uint8Array | null,
): Meta {
  const preview = previewFactsOf(meta, bytes);
  return preview === null ? meta : { ...meta, preview };
}
