import type { AttachmentMeta, MessageRef } from "@maildust/contracts";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";

import { fetchAttachment } from "../state/reader";
import { showToast } from "./toasts";

const REVOKE_AFTER_MILLIS = 60_000;
const SCRIPTLESS_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "application/pdf",
  "text/plain",
]);

function cannotRunScript(mimeType: string): boolean {
  const essence = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return SCRIPTLESS_TYPES.has(essence);
}

/**
 * Fetches an attachment and opens it in its default app, previews it with Quick Look, or saves it
 * to Downloads, under the file name and type of the `attachment` given. Without the desktop shell,
 * opening and previewing fall back to a new tab for types that cannot run script, and to a
 * download for everything else.
 */
export async function deliverAttachment(
  message: MessageRef,
  attachment: AttachmentMeta,
  mode: "open" | "quickLook" | "save",
): Promise<void> {
  const desktop = window.maildustDesktop;
  if (desktop !== undefined && mode !== "save") {
    const opened = await desktop
      .openAttachment({ message, attachmentId: attachment.id, fileName: attachment.fileName }, mode)
      .catch(() => false);
    if (!opened) {
      showToast({
        title: `Couldn't open ${attachment.fileName}`,
        description: "macOS could not open the file.",
        tone: "error",
      });
    }
    return;
  }
  const exit = await fetchAttachment(message, attachment.id);
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause);
    const description = error instanceof Error ? error.message : "Try again in a moment.";
    showToast({ title: `Couldn't open ${attachment.fileName}`, description, tone: "error" });
    return;
  }
  const content = exit.value;
  const blob = new Blob([content.data.slice()], { type: attachment.mimeType });
  const url = URL.createObjectURL(blob);
  if (mode === "save" || !cannotRunScript(attachment.mimeType)) {
    const link = document.createElement("a");
    link.href = url;
    link.download = attachment.fileName;
    link.click();
  } else {
    window.open(url, "_blank");
  }
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MILLIS);
}
