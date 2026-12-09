import { useAtomValue } from "@effect/atom-react";
import { declaredDelimiter } from "@maildust/shared/tableRecords";
import type { AttachmentMeta, MessageRef } from "@maildust/contracts";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isEditableTarget, overlayOpen } from "~/keyboard";
import {
  attachmentFileUrl,
  attachmentPictureUrl,
  displayFileName,
  fileDescription,
  fileTypeLabel,
  hasPagePicture,
  isPicture,
} from "~/lib/attachmentFiles";
import { cn } from "~/lib/utils";
import {
  type AttachmentPreviewState,
  attachmentPreviewAtom,
  closeAttachmentPreview,
  openInAnotherApp,
  saveAttachments,
  showAttachmentInPreview,
  stepAttachmentPreview,
} from "~/state/attachments";
import { messageRefKey } from "~/state/scopes";
import { openConversationAtom } from "~/state/selection";

import { ICON } from "../../ui/icons";
import { IconButton } from "../../ui/icon-button";
import { FileMeta, retryOf, useFileStatus } from "./fileStatus";
import { PdfPages } from "./PdfPages";
import { PreviewPicture } from "./PreviewPicture";
import { PreviewText } from "./PreviewText";

type PreviewKind =
  | { readonly _tag: "notOnThisMac" }
  | { readonly _tag: "picture" }
  | { readonly _tag: "pdf" }
  | { readonly _tag: "text"; readonly format: "prose" | "code" | "table" }
  | { readonly _tag: "unavailable" };

function previewKindOf(attachment: AttachmentMeta): PreviewKind {
  if (!attachment.isDownloaded) return { _tag: "notOnThisMac" };
  const preview = attachment.preview;
  switch (preview?._tag) {
    case "picture":
      return { _tag: "picture" };
    case "pdf":
      return { _tag: "pdf" };
    case "text":
      return { _tag: "text", format: preview.format };
    case "document":
      if (preview.hasText) return { _tag: "text", format: "prose" };
      if (preview.picture !== null) return { _tag: "picture" };
      return { _tag: "unavailable" };
    default:
      return { _tag: "unavailable" };
  }
}

function staticDetail(attachment: AttachmentMeta): string {
  const preview = attachment.preview;
  if (!attachment.isDownloaded) return "Not on this Mac";
  if (preview?._tag === "picture" && preview.width !== null && preview.height !== null) {
    return `${preview.width.toLocaleString()} × ${preview.height.toLocaleString()}`;
  }
  if (preview?._tag === "document") return preview.label;
  return fileDescription(attachment);
}

function Notice({
  title,
  body,
  children,
}: {
  readonly title: string;
  readonly body: string;
  readonly children?: ReactNode;
}) {
  return (
    <div
      tabIndex={-1}
      className="flex size-full flex-col items-center justify-center gap-2 bg-ground px-reader text-center outline-none"
      data-preview-content="notice"
    >
      <p className="text-balance text-ui font-medium text-fg">{title}</p>
      <p className="max-w-[46ch] text-pretty text-label text-secondary">{body}</p>
      {children === undefined ? null : (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-3">{children}</div>
      )}
    </div>
  );
}

function TextButton({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 items-center rounded-button bg-soft px-3 text-label font-medium text-fg-body transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-chip focus-visible:bg-chip active:[scale:var(--motion-press-scale)]"
    >
      {children}
    </button>
  );
}

function PreviewContent({
  message,
  attachment,
  onDetail,
}: {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
  readonly onDetail: (detail: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onFailed = useCallback(() => setFailed(true), []);
  const kind = previewKindOf(attachment);
  const baseUrl = attachmentFileUrl(message, attachment);
  const url = baseUrl === null || attempt === 0 ? baseUrl : `${baseUrl}&attempt=${attempt}`;
  const actions = (
    <>
      <TextButton onClick={() => void openInAnotherApp(message, attachment)}>
        Open in another app
      </TextButton>
      <TextButton onClick={() => void saveAttachments(message, [attachment])}>Save</TextButton>
    </>
  );
  if (kind._tag === "notOnThisMac") {
    return (
      <Notice
        title="Not on this Mac yet"
        body="Mail hasn't downloaded this file. It shows here once Mail has it."
      />
    );
  }
  if (kind._tag === "unavailable") {
    return (
      <Notice
        title={`${fileTypeLabel(attachment)} files can't be shown here`}
        body="Open it in the app that made it, or save it."
      >
        {actions}
      </Notice>
    );
  }
  if (failed || url === null) {
    return (
      <Notice title="Couldn't open" body="This file could not be shown here.">
        <TextButton
          onClick={() => {
            setFailed(false);
            setAttempt((current) => current + 1);
          }}
        >
          Try again
        </TextButton>
        {actions}
      </Notice>
    );
  }
  switch (kind._tag) {
    case "picture":
      return <PreviewPicture key={url} url={url} onFailed={onFailed} />;
    case "pdf":
      return <PdfPages key={url} url={url} onDetail={onDetail} onFailed={onFailed} />;
    case "text":
      return (
        <PreviewText
          key={url}
          url={url}
          format={kind.format}
          delimiter={declaredDelimiter(attachment.fileName, attachment.mimeType)}
          onDetail={onDetail}
          onFailed={onFailed}
        />
      );
  }
}

function stripPictureUrl(message: MessageRef, attachment: AttachmentMeta): string | null {
  if (isPicture(attachment)) return attachmentPictureUrl(message, attachment, 400);
  if (attachment.isDownloaded && hasPagePicture(attachment)) {
    return attachmentPictureUrl(message, attachment, "page");
  }
  return null;
}

function StripTile({
  message,
  attachment,
  current,
  index,
}: {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
  readonly current: boolean;
  readonly index: number;
}) {
  const pictureUrl = stripPictureUrl(message, attachment);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPicture = pictureUrl !== null && failedUrl !== pictureUrl;
  return (
    <button
      type="button"
      onClick={() => showAttachmentInPreview(index)}
      aria-label={displayFileName(attachment.fileName)}
      aria-current={current ? "true" : undefined}
      className={cn(
        "flex h-strip-tile-tall w-strip-tile shrink-0 items-center justify-center overflow-hidden rounded-button border-2 bg-soft transition-[scale,border-color] duration-120 ease-(--ease-out-quick) active:[scale:var(--motion-press-scale)]",
        current ? "border-fg" : "border-transparent hover:border-hairline-strong",
      )}
      data-strip-tile={attachment.id}
    >
      {!showPicture ? (
        <span className="text-type-label text-icon">{fileTypeLabel(attachment)}</span>
      ) : (
        <img
          src={pictureUrl}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailedUrl(pictureUrl)}
          className="size-full object-cover object-top"
        />
      )}
    </button>
  );
}

function focusFileInMessage(state: AttachmentPreviewState, attachmentId: string) {
  const section = document.querySelector(
    `[data-role="shown"] [data-attachments-of="${CSS.escape(messageRefKey(state.message))}"]`,
  );
  const cover = section?.querySelector<HTMLElement>(
    `[data-attachment-open="${CSS.escape(attachmentId)}"]`,
  );
  cover?.focus({ preventScroll: true });
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

function PreviewLayer({
  state,
  attachment,
}: {
  readonly state: AttachmentPreviewState;
  readonly attachment: AttachmentMeta;
}) {
  const status = useFileStatus(state.message, attachment);
  const [detail, setDetail] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const currentId = attachment.id;
  const onDetail = useCallback((text: string) => setDetail({ id: currentId, text }), [currentId]);
  const lastShown = useRef(state);
  useEffect(() => {
    lastShown.current = state;
  });

  useLayoutEffect(() => {
    layer.current
      ?.querySelector<HTMLElement>(
        `[data-preview-for="${CSS.escape(currentId)}"] [data-preview-content]`,
      )
      ?.focus({ preventScroll: true });
  }, [currentId]);

  useEffect(() => {
    layer.current
      ?.querySelector<HTMLElement>(`[data-strip-tile="${CSS.escape(currentId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentId]);

  useEffect(() => {
    const pane = layer.current?.parentElement;
    if (pane === null || pane === undefined) return;
    pane.setAttribute("data-previewing", "");
    return () => pane.removeAttribute("data-previewing");
  }, []);

  useEffect(
    () => () => {
      const last = lastShown.current;
      const shown = last.attachments[last.index];
      if (shown !== undefined) focusFileInMessage(last, shown.id);
    },
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (overlayOpen() || isEditableTarget(event.target)) return;
      if (event.key === "Escape" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        closeAttachmentPreview();
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        stepAttachmentPreview(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (SCROLL_KEYS.has(event.key)) event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  const message = state.message;
  const count = state.attachments.length;
  const shownDetail =
    detail !== null && detail.id === attachment.id ? detail.text : staticDetail(attachment);
  return (
    <div
      ref={layer}
      className="@container absolute inset-0 z-20 flex flex-col bg-ground"
      role="dialog"
      aria-label={displayFileName(attachment.fileName)}
      data-attachment-preview=""
    >
      <div className="app-drag flex h-topline shrink-0 items-center gap-3.5 border-b border-hairline px-actions pt-topline-pad pb-0 @max-[520px]:gap-2 @max-[520px]:px-4">
        <IconButton label="Back to the message" onClick={closeAttachmentPreview}>
          <ArrowLeftIcon {...ICON} />
        </IconButton>
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-ui font-semibold text-fg"
            title={displayFileName(attachment.fileName)}
            data-preview-name=""
          >
            {displayFileName(attachment.fileName)}
          </span>
          {status === null ? (
            <span className="tabular truncate text-row-meta text-muted" data-preview-detail="">
              {shownDetail}
            </span>
          ) : (
            <FileMeta
              description={shownDetail}
              status={status}
              onRetry={retryOf(status, message, attachment)}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 @max-[520px]:gap-1.5">
          {count > 1 ? (
            <div className="flex shrink-0 items-center gap-1 @max-[520px]:gap-0">
              <IconButton
                label="Previous file"
                disabled={state.index === 0}
                onClick={() => stepAttachmentPreview(-1)}
              >
                <ChevronLeftIcon {...ICON} />
              </IconButton>
              <span
                className="tabular shrink-0 whitespace-nowrap text-center text-label text-secondary"
                style={{ minWidth: `${String(count).length * 2 + 4}ch` }}
                data-preview-position=""
              >
                {state.index + 1} of {count}
              </span>
              <IconButton
                label="Next file"
                disabled={state.index === count - 1}
                onClick={() => stepAttachmentPreview(1)}
              >
                <ChevronRightIcon {...ICON} />
              </IconButton>
            </div>
          ) : null}
          {count > 1 ? <span className="h-5 w-px shrink-0 bg-hairline-strong" /> : null}
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton
              label="Save to Downloads"
              disabled={!attachment.isDownloaded}
              onClick={() => void saveAttachments(message, [attachment])}
            >
              <DownloadIcon {...ICON} />
            </IconButton>
            <IconButton
              label="Open in another app"
              disabled={!attachment.isDownloaded}
              onClick={() => void openInAnotherApp(message, attachment)}
            >
              <ArrowUpRightIcon {...ICON} />
            </IconButton>
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1" data-preview-for={attachment.id}>
        <PreviewContent
          key={attachment.id}
          message={message}
          attachment={attachment}
          onDetail={onDetail}
        />
      </div>
      {count > 1 ? (
        <div
          className="flex h-strip shrink-0 items-center justify-center-safe gap-2.5 overflow-x-auto overscroll-x-contain border-t border-hairline px-reader @max-[520px]:px-4"
          data-preview-strip=""
        >
          {state.attachments.map((file, index) => (
            <StripTile
              key={file.id}
              message={message}
              attachment={file}
              current={index === state.index}
              index={index}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * An attachment opened over the message, inside the reader pane, with the list still beside it.
 * Back, Escape or Space close it and return to the message as it was; the arrows step through the
 * message's files. Moving to another conversation closes it, and what it held is let go.
 */
export function AttachmentPreview() {
  const state = useAtomValue(attachmentPreviewAtom);
  const openId = useAtomValue(openConversationAtom)?.row.conversationId ?? null;
  const stale = state !== null && state.conversationId !== openId;
  useEffect(() => {
    if (stale) closeAttachmentPreview();
  }, [stale]);
  const attachment = state === null ? undefined : state.attachments[state.index];
  if (state === null || stale || attachment === undefined) return null;
  return <PreviewLayer state={state} attachment={attachment} />;
}
