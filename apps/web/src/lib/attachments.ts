import type { AttachmentMeta, MessageRef } from "@mailbridge/contracts";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";

import { fetchAttachment } from "../state/reader";
import { showToast } from "./toasts";

const REVOKE_AFTER_MILLIS = 60_000;

/** Fetches an attachment and either opens it in a new window or saves it to Downloads. */
export async function deliverAttachment(
  message: MessageRef,
  attachment: AttachmentMeta,
  mode: "open" | "save",
): Promise<void> {
  const exit = await fetchAttachment(message, attachment.id);
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause);
    const description = error instanceof Error ? error.message : "Try again in a moment.";
    showToast({ title: `Couldn't open ${attachment.fileName}`, description, tone: "error" });
    return;
  }
  const content = exit.value;
  const blob = new Blob([content.data.slice()], { type: content.mimeType });
  const url = URL.createObjectURL(blob);
  if (mode === "save") {
    const link = document.createElement("a");
    link.href = url;
    link.download = content.fileName;
    link.click();
  } else {
    window.open(url, "_blank");
  }
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MILLIS);
}
