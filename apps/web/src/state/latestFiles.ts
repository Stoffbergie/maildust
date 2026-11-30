import type { DesktopLocalFileResult } from "@mailbridge/contracts";

import { showToast } from "../lib/toasts";
import { formatFileSize, randomId } from "../lib/utils";
import { updateDraftWith } from "./compose";

export type LatestFileKind = "screenshot" | "download";

const NOT_FOUND: Record<LatestFileKind, string> = {
  screenshot: "No screenshot found",
  download: "Nothing in Downloads",
};

export function canAttachLatest(): boolean {
  return window.mailbridgeDesktop !== undefined;
}

function read(kind: LatestFileKind): Promise<DesktopLocalFileResult> | null {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return null;
  return kind === "screenshot" ? desktop.getLatestScreenshot() : desktop.getLatestDownload();
}

/** Attaches the newest screenshot, or the newest finished download, to a draft. */
export async function attachLatest(draftId: string, kind: LatestFileKind) {
  const reading = read(kind);
  if (reading === null) return;
  updateDraftWith(draftId, (draft) => ({ pendingAttachments: draft.pendingAttachments + 1 }));
  const result = await reading.catch((): DesktopLocalFileResult => ({ _tag: "notFound" }));
  updateDraftWith(draftId, (draft) => ({
    pendingAttachments: Math.max(0, draft.pendingAttachments - 1),
  }));
  if (result._tag === "notFound") {
    showToast({ title: NOT_FOUND[kind] });
    return;
  }
  if (result._tag === "tooLarge") {
    showToast({
      title: `${result.fileName} is too large to attach`,
      description: `It is ${formatFileSize(result.size)}; Mail takes up to ${formatFileSize(result.limit)}.`,
      tone: "error",
    });
    return;
  }
  const { file } = result;
  updateDraftWith(draftId, (draft) => ({
    attachments: [
      ...draft.attachments,
      {
        id: randomId(),
        fileName: file.fileName,
        mimeType: file.mimeType,
        size: file.size,
        data: file.data,
      },
    ],
  }));
}
