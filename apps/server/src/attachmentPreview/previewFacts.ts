// @effect-diagnostics nodeBuiltinImport:off -- Facts about large files are remembered by a hash of their ends and size.
import * as NodeCrypto from "node:crypto";

import type { AttachmentMeta, AttachmentPreview } from "@mailbridge/contracts";
import { declaredDelimiter } from "@mailbridge/shared/tableRecords";

import { attachmentKindOf } from "./attachmentKind.ts";
import { packagePicture } from "./packagePicture.ts";
import { MAX_PICTURE_SIDE, isKnownPicture, pictureSizeOf } from "./pictureSize.ts";
import type { RandomAccess } from "./randomAccess.ts";
import { FIRST_LINES_BYTES, firstLinesOf, firstRowsOf, looksLikeText } from "./textLines.ts";

const REMEMBERED_FACTS = 1_000;
const FINGERPRINT_BYTES = 64 * 1024;
const SVG_HEAD_BYTES = 4096;
const PICTURE_HEAD_BYTES = 256 * 1024;
const PDF_HEAD_BYTES = 1024;

/** Whether the file starts like a PDF, whatever its name says. */
function isPdfFile(head: Uint8Array): boolean {
  return Buffer.from(head).toString("latin1").includes("%PDF-");
}

const remembered = new Map<string, AttachmentPreview | null>();

function fingerprint(access: RandomAccess): string {
  return NodeCrypto.createHash("sha256")
    .update(access.read(0, FINGERPRINT_BYTES))
    .update(String(access.size))
    .update(access.read(Math.max(0, access.size - FINGERPRINT_BYTES), FINGERPRINT_BYTES))
    .digest("hex");
}

function rememberedOr(
  access: RandomAccess,
  work: () => AttachmentPreview | null,
): AttachmentPreview | null {
  const key = fingerprint(access);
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

function svgSize(head: Uint8Array): { readonly width: number; readonly height: number } | null {
  const text = new TextDecoder().decode(head);
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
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

function picturePreview(head: Uint8Array): AttachmentPreview | null {
  if (!isKnownPicture(head)) return null;
  const size = pictureSizeOf(head);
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
  access: RandomAccess,
): { readonly width: number; readonly height: number } | null {
  const picture = packagePicture(access);
  if (picture === null) return null;
  const size = pictureSizeOf(picture);
  return size._tag === "known" ? size.size : null;
}

/**
 * What the app can show of an attachment, decided first from its name and type and then from
 * only the part of the file each kind needs: a picture's header, an SVG's opening tag, a PDF's
 * header, a text file's first 16 KiB, or a package's central
 * directory. Nothing for a file the app cannot show, or one Mail has not downloaded.
 */
export function previewFactsOf(
  meta: Pick<AttachmentMeta, "fileName" | "mimeType">,
  access: RandomAccess | null,
): AttachmentPreview | null {
  if (access === null || access.size === 0) return null;
  const kind = attachmentKindOf(meta.fileName, meta.mimeType);
  switch (kind._tag) {
    case "picture":
      return picturePreview(access.read(0, PICTURE_HEAD_BYTES));
    case "svg": {
      const size = svgSize(access.read(0, SVG_HEAD_BYTES));
      return { _tag: "picture", width: size?.width ?? null, height: size?.height ?? null };
    }
    case "pdf":
      if (!isPdfFile(access.read(0, PDF_HEAD_BYTES))) return null;
      return { _tag: "pdf" };
    case "text": {
      const head = access.read(0, FIRST_LINES_BYTES);
      if (!looksLikeText(head)) return null;
      const firstLines = firstLinesOf(head);
      if (kind.format !== "table") return { _tag: "text", format: kind.format, firstLines };
      const firstRows = firstRowsOf(
        head,
        access.size <= FIRST_LINES_BYTES,
        declaredDelimiter(meta.fileName, meta.mimeType),
      );
      return { _tag: "text", format: kind.format, firstLines, firstRows };
    }
    case "document": {
      const { document } = kind;
      return rememberedOr(access, () => ({
        _tag: "document",
        label: document.label,
        picture: document.isPackage ? documentPicture(access) : null,
        hasText: document.hasText,
      }));
    }
    case "other":
      return null;
  }
}

/** Whether describing the attachment needs any of its bytes at all, from its name and type. */
export function needsBytesToDescribe(meta: Pick<AttachmentMeta, "fileName" | "mimeType">): boolean {
  return attachmentKindOf(meta.fileName, meta.mimeType)._tag !== "other";
}

/** The attachment with what the app can show of it. */
export function withPreviewFacts<Meta extends AttachmentMeta>(
  meta: Meta,
  access: RandomAccess | null,
): Meta {
  const preview = previewFactsOf(meta, access);
  return preview === null ? meta : { ...meta, preview };
}
