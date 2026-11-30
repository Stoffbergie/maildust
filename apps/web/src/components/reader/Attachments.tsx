import type { AttachmentMeta, MessageRef } from "@mailbridge/contracts";
import {
  CloudDownloadIcon,
  DownloadIcon,
  FileArchiveIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
} from "lucide-react";

import { attachmentDragProps } from "~/lib/attachmentDrag";
import { deliverAttachment } from "~/lib/attachments";
import { isDesktop } from "~/lib/desktop";
import { formatFileSize } from "~/lib/utils";

import { ICON } from "../ui/icons";
import { Tooltip } from "../ui/tooltip";

export function FileTypeIcon({ mimeType }: { readonly mimeType: string }) {
  const props = { ...ICON, className: "shrink-0 text-icon", "aria-hidden": true };
  if (mimeType.startsWith("image/")) return <FileImageIcon {...props} />;
  if (mimeType === "application/pdf" || mimeType.startsWith("text/")) {
    return <FileTextIcon {...props} />;
  }
  if (mimeType.includes("spreadsheet") || mimeType.includes("excel") || mimeType.includes("csv")) {
    return <FileSpreadsheetIcon {...props} />;
  }
  if (mimeType.includes("zip") || mimeType.includes("compressed")) {
    return <FileArchiveIcon {...props} />;
  }
  return <FileIcon {...props} />;
}

const CHIP_CLASS =
  "group relative flex h-attachment min-w-0 max-w-80 items-center gap-2.5 rounded-row bg-soft pr-3.5 pl-2.75";

function AttachmentChip({
  message,
  attachment,
}: {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
}) {
  const size = formatFileSize(attachment.size);
  if (!attachment.isDownloaded) {
    return (
      <Tooltip label="Apple Mail hasn't downloaded this yet. It appears once Mail has it.">
        <div className={CHIP_CLASS} data-attachment="not-downloaded">
          <CloudDownloadIcon {...ICON} className="shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0 truncate text-secondary">{attachment.fileName}</span>
          <span className="tabular shrink-0 text-meta text-secondary">{size}</span>
        </div>
      </Tooltip>
    );
  }
  return (
    <div
      className={CHIP_CLASS}
      data-attachment="ready"
      {...attachmentDragProps(message, attachment.id)}
    >
      <button
        type="button"
        onClick={() => void deliverAttachment(message, attachment, "open")}
        onKeyDown={(event) => {
          if (event.key !== " " || !isDesktop()) return;
          event.preventDefault();
          void deliverAttachment(message, attachment, "quickLook");
        }}
        className="absolute inset-0 rounded-row outline-none focus-visible:outline-2"
        aria-label={`Open ${attachment.fileName}`}
      />
      <FileTypeIcon mimeType={attachment.mimeType} />
      <span className="pointer-events-none min-w-0 truncate text-fg-body">
        {attachment.fileName}
      </span>
      <span className="relative flex shrink-0 items-center justify-end">
        <span className="tabular text-meta text-secondary group-hover:invisible">{size}</span>
        <Tooltip label="Save to Downloads">
          <button
            type="button"
            onClick={() => void deliverAttachment(message, attachment, "save")}
            aria-label={`Save ${attachment.fileName}`}
            className="invisible absolute -right-1.5 flex size-7 items-center justify-center rounded-button text-icon outline-none hover:bg-chip hover:text-fg focus-visible:visible group-hover:visible"
          >
            <DownloadIcon size={15} strokeWidth={2.2} />
          </button>
        </Tooltip>
      </span>
    </div>
  );
}

/** A message's files: one quiet chip each. Clicking opens it; saving appears on hover. */
export function Attachments({
  message,
  attachments,
}: {
  readonly message: MessageRef;
  readonly attachments: ReadonlyArray<AttachmentMeta>;
}) {
  const shown = attachments.filter((attachment) => !attachment.isInline);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2.5 pt-6.5" data-attachments="">
      {shown.map((attachment) => (
        <AttachmentChip key={attachment.id} message={message} attachment={attachment} />
      ))}
    </div>
  );
}
