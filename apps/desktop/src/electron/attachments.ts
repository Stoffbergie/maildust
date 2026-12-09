// @effect-diagnostics nodeBuiltinImport:off -- Attachments are written to a private temporary folder before macOS opens them.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  DesktopAttachmentMode,
  DesktopAttachmentToSave,
  DesktopServerConnection,
} from "@maildust/contracts";
import * as Electron from "electron";

import { fetchRawAttachment, writeStreamToPath } from "../backend/attachmentStream.ts";

const FOLDER_NAME = "Maildust Attachments";
const MAX_FILE_NAME_BYTES = 255;
/** The fewest bytes of a name kept before its extension: one character, so any extension that fits is kept whole. */
const MIN_STEM_BYTES = 1;
const HIDDEN_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** The longest start of `text` that fits in `limit` UTF-8 bytes, never splitting a character. */
function cutToBytes(text: string, limit: number): string {
  let kept = "";
  for (const character of text) {
    if (byteLength(kept + character) > limit) break;
    kept += character;
  }
  return kept;
}

/**
 * A file name that cannot leave its folder, hide itself or disguise its type: only the last part
 * of any path, no control, invisible or direction-changing characters, no separators, no leading
 * dots, and short enough in UTF-8 bytes to leave `reservedBytes` free for a suffix such as " 2"
 * while keeping its extension.
 */
export function safeFileName(fileName: string, reservedBytes = 0): string {
  const lastPart = NodePath.basename(fileName.replaceAll("\\", "/"));
  const cleaned = lastPart
    .replace(HIDDEN_CHARACTERS, "")
    .replace(/[/:]/g, "_")
    .replace(/^[\s.]+/, "")
    .trimEnd();
  const name = cleaned === "" ? "attachment" : cleaned;
  const limit = MAX_FILE_NAME_BYTES - reservedBytes;
  if (byteLength(name) <= limit) return name;
  const extension = NodePath.extname(name);
  const roomForStem = limit - byteLength(extension);
  if (extension === "" || roomForStem < MIN_STEM_BYTES) return cutToBytes(name, limit).trimEnd();
  const stem = cutToBytes(name.slice(0, -extension.length), roomForStem).trimEnd();
  const keptStem = stem === "" ? cutToBytes("attachment", roomForStem) : stem;
  return `${keptStem}${extension}`;
}

/** Removes attachments written by earlier runs. */
export async function clearAttachmentFolder(): Promise<void> {
  const folder = NodePath.join(Electron.app.getPath("temp"), FOLDER_NAME);
  await NodeFS.rm(folder, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Streams an attachment from the local server to its own folder under the temporary directory,
 * readable only by this user, then opens it in its default app or previews it with Quick Look.
 */
export async function openAttachment(
  window: Electron.BrowserWindow,
  connection: DesktopServerConnection,
  target: DesktopAttachmentToSave & { readonly fileName?: string },
  mode: DesktopAttachmentMode,
): Promise<boolean> {
  const fetched = await fetchRawAttachment(connection, target.message, target.attachmentId);
  if (fetched === null) return false;
  const folder = NodePath.join(
    Electron.app.getPath("temp"),
    FOLDER_NAME,
    NodeCrypto.randomBytes(8).toString("hex"),
  );
  const chosenName =
    target.fileName !== undefined && target.fileName.trim() !== ""
      ? target.fileName
      : fetched.fileName;
  const name = safeFileName(chosenName);
  const path = NodePath.join(folder, name);
  try {
    await NodeFS.mkdir(folder, { recursive: true, mode: 0o700 });
    await writeStreamToPath(fetched.body, path, 0o600);
  } catch {
    await fetched.body.cancel().catch(() => undefined);
    await NodeFS.rm(folder, { recursive: true, force: true }).catch(() => undefined);
    return false;
  }
  if (mode === "quickLook") {
    window.previewFile(path, name);
    return true;
  }
  const failure = await Electron.shell.openPath(path);
  return failure === "";
}
