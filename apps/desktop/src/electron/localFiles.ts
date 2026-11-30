// @effect-diagnostics nodeBuiltinImport:off -- Reads files the user picked or saved on this Mac.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { MAX_DRAFT_ATTACHMENT_BYTES, type DesktopLocalFileResult } from "@mailbridge/contracts";

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".html": "text/html",
  ".json": "application/json",
  ".zip": "application/zip",
  ".ics": "text/calendar",
  ".vcf": "text/vcard",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".key": "application/vnd.apple.keynote",
  ".pages": "application/vnd.apple.pages",
  ".numbers": "application/vnd.apple.numbers",
};

export function mimeTypeFor(fileName: string): string {
  return MIME_TYPES[NodePath.extname(fileName).toLowerCase()] ?? "application/octet-stream";
}

/** Reads a regular file ready to attach, refusing anything over the size a draft may carry. */
export async function readLocalFile(path: string): Promise<DesktopLocalFileResult> {
  const fileName = NodePath.basename(path);
  try {
    const stats = await NodeFS.stat(path);
    if (!stats.isFile()) return { _tag: "notFound" };
    if (stats.size > MAX_DRAFT_ATTACHMENT_BYTES) {
      return { _tag: "tooLarge", fileName, size: stats.size, limit: MAX_DRAFT_ATTACHMENT_BYTES };
    }
    const data = new Uint8Array(await NodeFS.readFile(path));
    return {
      _tag: "file",
      file: { fileName, mimeType: mimeTypeFor(fileName), size: data.byteLength, data },
    };
  } catch {
    return { _tag: "notFound" };
  }
}
