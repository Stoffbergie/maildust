import type { AttachmentMeta, MessageRef } from "@mailbridge/contracts";
import {
  CloudDownloadIcon,
  DownloadIcon,
  EyeIcon,
  FileArchiveIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
} from "lucide-react";

import { deliverAttachment } from "~/lib/attachments";
import { isDesktop } from "~/lib/desktop";
import { cn, formatFileSize } from "~/lib/utils";

import { Tooltip } from "../ui/tooltip";

function FileTypeIcon({ mimeType }: { readonly mimeType: string }) {
  const className = "size-4.5 shrink-0 text-accent";
  if (mimeType.startsWith("image/")) return <FileImageIcon className={className} />;
  if (mimeType === "application/pdf" || mimeType.startsWith("text/")) {
    return <FileTextIcon className={className} />;
  }
  if (mimeType.includes("spreadsheet") || mimeType.includes("excel") || mimeType.includes("csv")) {
    return <FileSpreadsheetIcon className={className} />;
  }
  if (mimeType.includes("zip") || mimeType.includes("compressed")) {
    return <FileArchiveIcon className={className} />;
  }
  return <FileIcon className={className} />;
}

function AttachmentChip({
  message,
  attachment,
}: {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
}) {
  if (!attachment.isDownloaded) {
    return (
      <Tooltip label="Apple Mail hasn't downloaded this attachment yet. It will appear once Mail syncs it.">
        <div
          className="flex h-11 min-w-0 max-w-64 items-center gap-2.5 rounded-lg border border-hairline border-dashed px-2.5 text-muted-foreground"
          data-attachment="not-downloaded"
        >
          <CloudDownloadIcon className="size-4.5 shrink-0" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-[13px]">{attachment.fileName}</span>
            <span className="text-[12.5px]">Not downloaded · {formatFileSize(attachment.size)}</span>
          </div>
        </div>
      </Tooltip>
    );
  }
  return (
    <div
      className="group flex h-11 min-w-0 max-w-64 items-center rounded-lg border border-hairline bg-background hover:bg-hover dark:bg-white/[0.03]"
      data-attachment="ready"
    >
      <button
        type="button"
        onClick={() => void deliverAttachment(message, attachment, "open")}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-2.5 text-left outline-none"
        aria-label={`Open ${attachment.fileName}`}
      >
        <FileTypeIcon mimeType={attachment.mimeType} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[13px]">{attachment.fileName}</span>
          <span className="text-[12.5px] text-muted-foreground">{formatFileSize(attachment.size)}</span>
        </span>
      </button>
      {isDesktop() ? (
        <Tooltip label="Quick Look">
          <button
            type="button"
            onClick={() => void deliverAttachment(message, attachment, "quickLook")}
            aria-label={`Quick Look ${attachment.fileName}`}
            className="ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <EyeIcon className="size-3.5" />
          </button>
        </Tooltip>
      ) : null}
      <Tooltip label="Save to Downloads">
        <button
          type="button"
          onClick={() => void deliverAttachment(message, attachment, "save")}
          aria-label={`Save ${attachment.fileName}`}
          className={cn(
            "mr-1.5 ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
          )}
        >
          <DownloadIcon className="size-3.5" />
        </button>
      </Tooltip>
    </div>
  );
}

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
    <div className="mt-4 flex flex-wrap gap-2" data-attachments="">
      {shown.map((attachment) => (
        <AttachmentChip key={attachment.id} message={message} attachment={attachment} />
      ))}
    </div>
  );
}
