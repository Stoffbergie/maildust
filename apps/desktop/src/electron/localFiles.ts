// @effect-diagnostics nodeBuiltinImport:off -- Reads files the user picked or saved on this Mac.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import { MAX_DRAFT_ATTACHMENT_BYTES, type DesktopLocalFileResult } from "@maildust/contracts";
import { mimeTypeFor } from "@maildust/shared/mimeTypes";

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
