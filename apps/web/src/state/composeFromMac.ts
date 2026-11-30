import type { DesktopOpenedFile } from "@mailbridge/contracts";

import { parseAddressList } from "../lib/addresses";
import { showToast } from "../lib/toasts";
import { formatFileSize, randomId } from "../lib/utils";
import { type ComposeAttachment, addFilesToDraft, startMessageWith } from "./compose";

function attachmentsFrom(
  files: ReadonlyArray<DesktopOpenedFile>,
): ReadonlyArray<ComposeAttachment> {
  return files.flatMap((entry) =>
    entry._tag === "file"
      ? [
          {
            id: randomId(),
            fileName: entry.file.fileName,
            mimeType: entry.file.mimeType,
            size: entry.file.size,
            data: entry.file.data,
          },
        ]
      : [],
  );
}

function reportTooLarge(files: ReadonlyArray<DesktopOpenedFile>) {
  const tooLarge = files.filter((entry) => entry._tag === "tooLarge");
  const first = tooLarge[0];
  if (first === undefined || first._tag !== "tooLarge") return;
  showToast({
    title:
      tooLarge.length === 1
        ? `${first.fileName} is too large to attach`
        : `${tooLarge.length} files are too large to attach`,
    description: `Mail takes up to ${formatFileSize(first.limit)} at a time.`,
    tone: "error",
  });
}

/** Starts a new message with files dropped on the window. */
export function startMessageWithFiles(files: ReadonlyArray<File>) {
  if (files.length === 0) return;
  const draftId = startMessageWith({});
  void addFilesToDraft(draftId, files);
}

/**
 * Mail links clicked anywhere on the Mac, and files dropped on the Dock icon or opened with
 * Mailbridge, each open the composer filled in.
 */
export function startComposingFromMac(): () => void {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return () => undefined;
  const stopLinks = desktop.onComposeLink((link) => {
    startMessageWith({
      to: parseAddressList(link.to.join(",")),
      cc: parseAddressList(link.cc.join(",")),
      bcc: parseAddressList(link.bcc.join(",")),
      subject: link.subject,
      body: link.body,
    });
  });
  const stopFiles = desktop.onOpenFiles((files) => {
    reportTooLarge(files);
    const attachments = attachmentsFrom(files);
    if (attachments.length > 0) startMessageWith({ attachments });
  });
  return () => {
    stopLinks();
    stopFiles();
  };
}
