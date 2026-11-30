// @effect-diagnostics nodeBuiltinImport:off -- A dragged attachment is written to a private temporary file first.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  AttachmentId,
  MAIL_METHODS,
  MessageRef,
  type AttachmentContent,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { DesktopMailClient } from "../backend/DesktopMailClient.ts";
import { START_ATTACHMENT_DRAG_CHANNEL } from "../ipc/channels.ts";
import { safeFileName } from "./attachments.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";

const FOLDER_NAME = "Mailbridge Drags";

type FetchAttachment = (
  message: MessageRef,
  attachmentId: AttachmentId,
) => Promise<AttachmentContent | null>;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

const isMessageRef = Schema.is(MessageRef);
const isAttachmentId = Schema.is(AttachmentId);

/** Files written this run, by message key and attachment, so a second drag reuses the first. */
const written = new Map<string, string>();

function dragFolder(): string {
  return NodePath.join(Electron.app.getPath("temp"), FOLDER_NAME);
}

/** Removes every file dragged out in this or an earlier run. */
export function clearDragFolder(): void {
  written.clear();
  NodeFS.rmSync(dragFolder(), { recursive: true, force: true });
}

async function writeDragFile(content: AttachmentContent): Promise<string> {
  const folder = NodePath.join(dragFolder(), NodeCrypto.randomBytes(8).toString("hex"));
  const path = NodePath.join(folder, safeFileName(content.fileName));
  await NodeFS.promises.mkdir(folder, { recursive: true, mode: 0o700 });
  await NodeFS.promises.writeFile(path, content.data, { mode: 0o600 });
  return path;
}

async function preparedFile(
  fetchAttachment: FetchAttachment,
  message: MessageRef,
  attachmentId: AttachmentId,
): Promise<string | null> {
  const cacheKey = JSON.stringify([message.key, message.mailboxId, attachmentId]);
  const cached = written.get(cacheKey);
  if (cached !== undefined && NodeFS.existsSync(cached)) return cached;
  const content = await fetchAttachment(message, attachmentId);
  if (content === null) return null;
  const path = await writeDragFile(content);
  written.set(cacheKey, path);
  return path;
}

/**
 * Drags an attachment out to Finder or another app as a real file: fetched from the server,
 * written under its own name to a private temporary folder, and dragged with its Finder icon,
 * which is ready at once while the mouse is still down. The folder is cleared at every start and
 * quit; receiving apps copy the file before then.
 */
export const handleAttachmentDrag = Effect.fn("desktop.handleAttachmentDrag")(function* (
  isTrustedSender: IsTrustedSender,
) {
  const client = yield* DesktopMailClient;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const fetchAttachment: FetchAttachment = (message, attachmentId) =>
    runPromise(
      client[MAIL_METHODS.messagesAttachment]({ message, attachmentId }).pipe(
        Effect.orElseSucceed(() => null),
      ),
    );
  Electron.ipcMain.handle(
    START_ATTACHMENT_DRAG_CHANNEL,
    async (event, message: unknown, attachmentId: unknown) => {
      if (!isTrustedSender(event) || !isMessageRef(message) || !isAttachmentId(attachmentId)) {
        return false;
      }
      try {
        const path = await preparedFile(fetchAttachment, message, attachmentId);
        if (path === null) return false;
        const icon = await Electron.app.getFileIcon(path, { size: "normal" });
        if (!isHiddenVerification) event.sender.startDrag({ file: path, icon });
        return true;
      } catch {
        return false;
      }
    },
  );
  Electron.app.on("will-quit", clearDragFolder);
});
