// @effect-diagnostics nodeBuiltinImport:off -- Attachments are written to a private temporary folder before macOS opens them.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

import type { DesktopAttachmentMode } from "@mailbridge/contracts";
import * as Electron from "electron";

const FOLDER_NAME = "Mailbridge Attachments";
const MAX_FILE_NAME_LENGTH = 200;

/** A file name that cannot leave its folder or hide itself: no separators, no control characters. */
export function safeFileName(fileName: string): string {
  const cleaned = NodePath.basename(fileName.replaceAll("\\", "/"))
    .replace(/[\u0000-\u001f\u007f/:]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);
  return cleaned === "" ? "attachment" : cleaned;
}

/** Removes attachments written by earlier runs. */
export async function clearAttachmentFolder(): Promise<void> {
  const folder = NodePath.join(Electron.app.getPath("temp"), FOLDER_NAME);
  await NodeFS.rm(folder, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Writes an attachment to its own folder under the temporary directory, readable only by this
 * user, then opens it in its default app or previews it with Quick Look.
 */
export async function openAttachment(
  window: Electron.BrowserWindow,
  file: { readonly fileName: string; readonly data: Uint8Array },
  mode: DesktopAttachmentMode,
): Promise<boolean> {
  const folder = NodePath.join(
    Electron.app.getPath("temp"),
    FOLDER_NAME,
    NodeCrypto.randomBytes(8).toString("hex"),
  );
  const name = safeFileName(file.fileName);
  const path = NodePath.join(folder, name);
  try {
    await NodeFS.mkdir(folder, { recursive: true, mode: 0o700 });
    await NodeFS.writeFile(path, file.data, { mode: 0o600 });
  } catch {
    return false;
  }
  if (mode === "quickLook") {
    window.previewFile(path, name);
    return true;
  }
  const failure = await Electron.shell.openPath(path);
  return failure === "";
}
