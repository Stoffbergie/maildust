import { useAtomValue } from "@effect/atom-react";
import type { AttachmentMeta, MessageRef } from "@mailbridge/contracts";

import { cn } from "~/lib/utils";
import { type FileStatus, fileStatusAtom, fileStatusKey } from "~/state/attachments";

export function useFileStatus(message: MessageRef, attachment: AttachmentMeta): FileStatus | null {
  return useAtomValue(fileStatusAtom).get(fileStatusKey(message, attachment)) ?? null;
}

function statusWords(status: FileStatus): string {
  switch (status._tag) {
    case "saving":
      return "Saving…";
    case "opening":
      return "Opening…";
    case "saved":
      return "In Downloads";
    case "saveFailed":
      return "Couldn't save";
    case "openFailed":
      return "Couldn't open";
  }
}

function isFailure(status: FileStatus): boolean {
  return status._tag === "saveFailed" || status._tag === "openFailed";
}

/**
 * The quiet line under a file's name: what it is and its size while it rests, and in words what
 * is happening to it otherwise, with a way to try again after a failure.
 */
export function FileMeta({
  description,
  status,
  notOnThisMac,
  onRetry,
  className,
}: {
  readonly description: string;
  readonly status: FileStatus | null;
  readonly notOnThisMac?: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly className?: string;
}) {
  if (status === null) {
    return (
      <span
        className={cn("tabular truncate text-row-meta text-row-quiet", className)}
        data-file-meta=""
      >
        {notOnThisMac === true ? `Not on this Mac · ${description}` : description}
      </span>
    );
  }
  const failed = isFailure(status);
  return (
    <span
      className={cn("flex min-w-0 items-center gap-2 text-row-meta", className)}
      data-file-meta=""
      data-file-status={status._tag}
    >
      <span className={cn("truncate", failed ? "text-danger" : "text-icon")}>
        {statusWords(status)}
      </span>
      {failed && onRetry !== undefined ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onRetry();
          }}
          className="pointer-events-auto relative z-10 shrink-0 rounded-button font-medium text-icon outline-none hover:text-fg focus-visible:text-fg"
        >
          Try again
        </button>
      ) : null}
    </span>
  );
}
