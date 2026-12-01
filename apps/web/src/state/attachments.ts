import type { AttachmentMeta, ConversationId, MessageRef } from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { displayFileName } from "../lib/attachmentFiles";
import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { fetchAttachment } from "./reader";
import { messageRefKey } from "./scopes";

/** How long saving or opening runs before the file says so; anything quicker says nothing. */
const NOTICEABLE_MILLIS = 300;

/** What a file is doing, written on it in words. A file at rest has no status. */
export type FileStatus =
  | { readonly _tag: "saving" }
  | { readonly _tag: "opening" }
  | { readonly _tag: "saved" }
  | { readonly _tag: "saveFailed" }
  | { readonly _tag: "openFailed" }
  | { readonly _tag: "pictureFailed" };

export const fileStatusAtom = Atom.make<ReadonlyMap<string, FileStatus>>(new Map()).pipe(
  Atom.keepAlive,
);

export function fileStatusKey(message: MessageRef, attachment: Pick<AttachmentMeta, "id">): string {
  return `${messageRefKey(message)}|${attachment.id}`;
}

function setStatus(key: string, status: FileStatus | null) {
  appAtomRegistry.update(fileStatusAtom, (current) => {
    const next = new Map(current);
    if (status === null) next.delete(key);
    else next.set(key, status);
    return next;
  });
}

/** Says a file is busy only once it has been busy long enough to notice; returns a way to stop. */
function noticeIfSlow(keys: ReadonlyArray<string>, status: FileStatus): () => void {
  const timer = setTimeout(() => {
    for (const key of keys) setStatus(key, status);
  }, NOTICEABLE_MILLIS);
  return () => clearTimeout(timer);
}

async function saveInBrowser(message: MessageRef, attachment: AttachmentMeta): Promise<boolean> {
  const exit = await fetchAttachment(message, attachment.id);
  if (Exit.isFailure(exit)) return false;
  const blob = new Blob([exit.value.data.slice()], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = displayFileName(attachment.fileName);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

async function saveFiles(
  message: MessageRef,
  attachments: ReadonlyArray<AttachmentMeta>,
): Promise<ReadonlyArray<string | null | false>> {
  const desktop = window.mailbridgeDesktop;
  if (desktop !== undefined) {
    const paths = await desktop.saveAttachments(
      attachments.map((attachment) => ({ message, attachmentId: attachment.id })),
    );
    return attachments.map((_, index) => paths[index] ?? false);
  }
  const results: Array<null | false> = [];
  for (const attachment of attachments) {
    results.push((await saveInBrowser(message, attachment)) ? null : false);
  }
  return results;
}

/**
 * Saves files to Downloads. Each file says "In Downloads" once saved, or that it could not be
 * saved; saving several also confirms once, with a way to see them in Finder on the desktop.
 */
export async function saveAttachments(
  message: MessageRef,
  attachments: ReadonlyArray<AttachmentMeta>,
): Promise<void> {
  const ready = attachments.filter((attachment) => attachment.isDownloaded);
  if (ready.length === 0) return;
  const keys = ready.map((attachment) => fileStatusKey(message, attachment));
  for (const key of keys) setStatus(key, null);
  const stopNotice = noticeIfSlow(keys, { _tag: "saving" });
  const results = await saveFiles(message, ready).catch(() => ready.map((): false => false));
  stopNotice();
  results.forEach((result, index) => {
    const key = keys[index];
    if (key !== undefined)
      setStatus(key, result === false ? { _tag: "saveFailed" } : { _tag: "saved" });
  });
  if (ready.length < 2) return;
  const saved = results.filter((result) => result !== false);
  if (saved.length === 0) return;
  const firstPath = saved.find((result) => typeof result === "string");
  const desktop = window.mailbridgeDesktop;
  showToast({
    title:
      saved.length === 1 ? "1 file saved to Downloads" : `${saved.length} files saved to Downloads`,
    ...(desktop === undefined || firstPath === undefined || firstPath === null
      ? {}
      : {
          action: {
            label: "Show in Finder",
            run: () => void desktop.showSavedAttachment(firstPath),
          },
        }),
  });
}

/**
 * Opens a file in the app macOS gives it, only ever on the user's explicit ask. Without the
 * desktop shell it is saved instead, since a browser cannot hand a file to another app.
 */
export async function openInAnotherApp(
  message: MessageRef,
  attachment: AttachmentMeta,
): Promise<void> {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) {
    await saveAttachments(message, [attachment]);
    return;
  }
  const key = fileStatusKey(message, attachment);
  setStatus(key, null);
  const stopNotice = noticeIfSlow([key], { _tag: "opening" });
  const exit = await fetchAttachment(message, attachment.id);
  const opened = Exit.isSuccess(exit)
    ? await desktop
        .openAttachment({ fileName: exit.value.fileName, data: exit.value.data }, "open")
        .catch(() => false)
    : false;
  stopNotice();
  setStatus(key, opened ? null : { _tag: "openFailed" });
}

export function clearFileStatus(message: MessageRef, attachment: AttachmentMeta) {
  setStatus(fileStatusKey(message, attachment), null);
}

/** The file open in the preview, among the files of the message it came from. */
export interface AttachmentPreviewState {
  readonly conversationId: ConversationId;
  readonly message: MessageRef;
  readonly attachments: ReadonlyArray<AttachmentMeta>;
  readonly index: number;
}

export const attachmentPreviewAtom = Atom.make<AttachmentPreviewState | null>(null).pipe(
  Atom.keepAlive,
);

export function openAttachmentPreview(state: AttachmentPreviewState) {
  appAtomRegistry.set(attachmentPreviewAtom, state);
}

export function closeAttachmentPreview() {
  appAtomRegistry.set(attachmentPreviewAtom, null);
}

export function stepAttachmentPreview(offset: 1 | -1) {
  appAtomRegistry.update(attachmentPreviewAtom, (current) => {
    if (current === null) return current;
    const index = current.index + offset;
    if (index < 0 || index >= current.attachments.length) return current;
    return { ...current, index };
  });
}

export function showAttachmentInPreview(index: number) {
  appAtomRegistry.update(attachmentPreviewAtom, (current) =>
    current === null || index < 0 || index >= current.attachments.length
      ? current
      : { ...current, index },
  );
}
