// @effect-diagnostics nodeBuiltinImport:off -- Saved attachments are written to the Downloads folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { AttachmentId, MessageRef } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { fetchRawAttachment, pipeAttachmentStream } from "../backend/attachmentStream.ts";
import { DesktopBackend } from "../backend/DesktopBackend.ts";
import { SAVE_ATTACHMENTS_CHANNEL, SHOW_SAVED_ATTACHMENT_CHANNEL } from "../ipc/channels.ts";
import { safeFileName } from "./attachments.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";

const MAX_FILES_PER_SAVE = 100;
const MAX_NAME_ATTEMPTS = 1_000;
/** Room kept in a name for the longest suffix a copy can get, " 1000". */
const SUFFIX_BYTES = 5;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

const isAttachmentToSave = Schema.is(
  Schema.Struct({ message: MessageRef, attachmentId: AttachmentId }),
);

/** Paths this run saved, the only ones the app may show in Finder. */
const savedPaths = new Set<string>();

function splitName(name: string): { readonly stem: string; readonly extension: string } {
  const extension = NodePath.extname(name);
  if (extension === "" || extension === name) return { stem: name, extension: "" };
  return { stem: name.slice(0, -extension.length), extension };
}

/**
 * Streams the file into the folder under its own name, or with " 2", " 3" and so on before the
 * extension when that name is taken, the way Finder names copies. Nothing is ever overwritten.
 */
async function writeUniqueStream(
  folder: string,
  fileName: string,
  body: ReadableStream<Uint8Array>,
): Promise<string> {
  const { stem, extension } = splitName(safeFileName(fileName, SUFFIX_BYTES));
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const name = attempt === 1 ? `${stem}${extension}` : `${stem} ${attempt}${extension}`;
    const path = NodePath.join(folder, name);
    let handle: NodeFS.promises.FileHandle;
    try {
      handle = await NodeFS.promises.open(path, "wx", 0o644);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        await body.cancel().catch(() => undefined);
        throw error;
      }
      continue;
    }
    try {
      await pipeAttachmentStream(body, handle.createWriteStream());
      return path;
    } catch (error) {
      await handle.close().catch(() => undefined);
      await NodeFS.promises.unlink(path).catch(() => undefined);
      throw error;
    }
  }
  await body.cancel().catch(() => undefined);
  throw new Error("No free name for the file in Downloads.");
}

/**
 * Saves attachments to Downloads, streamed from the server and written under their own names,
 * and shows a saved one in Finder when asked. Only paths saved in this run can be shown.
 */
export const handleAttachmentSaving = Effect.fn("desktop.handleAttachmentSaving")(function* (
  isTrustedSender: IsTrustedSender,
) {
  const backend = yield* DesktopBackend;
  const saveOne = async (
    message: MessageRef,
    attachmentId: AttachmentId,
  ): Promise<string | null> => {
    const fetched = await fetchRawAttachment(backend.connection, message, attachmentId);
    if (fetched === null) return null;
    try {
      const path = await writeUniqueStream(
        Electron.app.getPath("downloads"),
        fetched.fileName,
        fetched.body,
      );
      savedPaths.add(path);
      return path;
    } catch {
      return null;
    }
  };
  Electron.ipcMain.handle(SAVE_ATTACHMENTS_CHANNEL, async (event, files: unknown) => {
    if (!isTrustedSender(event) || !Array.isArray(files) || files.length > MAX_FILES_PER_SAVE) {
      return [];
    }
    const paths: Array<string | null> = [];
    for (const file of files) {
      paths.push(isAttachmentToSave(file) ? await saveOne(file.message, file.attachmentId) : null);
    }
    return paths;
  });
  Electron.ipcMain.handle(SHOW_SAVED_ATTACHMENT_CHANNEL, (event, path: unknown) => {
    if (!isTrustedSender(event) || typeof path !== "string" || !savedPaths.has(path)) return false;
    if (!NodeFS.existsSync(path)) return false;
    if (!isHiddenVerification) Electron.shell.showItemInFolder(path);
    return true;
  });
});
