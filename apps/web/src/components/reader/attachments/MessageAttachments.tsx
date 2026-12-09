import type {
  AttachmentMeta,
  AttachmentPictureSize,
  MessageRef,
  MessageSummary,
  TextFormat,
} from "@maildust/contracts";
import {
  declaredDelimiter,
  readTableRecords,
  type TableDelimiter,
} from "@maildust/shared/tableRecords";
import { ArrowUpRightIcon, DownloadIcon } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useState } from "react";

import { attachmentDragProps } from "~/lib/attachmentDrag";
import {
  attachmentPictureUrl,
  displayFileName,
  fileDescription,
  fileTypeLabel,
  hasPagePicture,
  pictureRatio,
} from "~/lib/attachmentFiles";
import { cn, formatFileSize } from "~/lib/utils";
import { openAttachmentPreview, openInAnotherApp, saveAttachments } from "~/state/attachments";
import { messageRefKey, refOf } from "~/state/scopes";

import { ICON } from "../../ui/icons";
import { Tooltip } from "../../ui/tooltip";
import { AttachmentPicture, type PictureLoad } from "./AttachmentPicture";
import { FileMeta, retryOf, useFileStatus } from "./fileStatus";
import { withPlaceKeys } from "./tableText";

type ShownAs = "page" | "text" | "picture" | "row";

const FIRST_ROWS = { maxRows: 12, maxColumns: 12, maxCellLength: 80, maxCells: 144 };

function shownAs(attachment: AttachmentMeta): ShownAs {
  if (!attachment.isDownloaded) return "row";
  switch (attachment.preview?._tag) {
    case "picture":
      return "picture";
    case "pdf":
      return "page";
    case "document":
      return hasPagePicture(attachment) ? "page" : "row";
    case "text":
      return "text";
    default:
      return "row";
  }
}

/** Pages and text first, then pictures together, then everything that cannot be shown. */
export function orderedAttachments(
  attachments: ReadonlyArray<AttachmentMeta>,
): ReadonlyArray<AttachmentMeta> {
  const rank: Record<ShownAs, number> = { page: 0, text: 0, picture: 1, row: 2 };
  return attachments
    .map((attachment, index) => ({ attachment, index }))
    .toSorted(
      (left, right) =>
        rank[shownAs(left.attachment)] - rank[shownAs(right.attachment)] ||
        left.index - right.index,
    )
    .map((entry) => entry.attachment);
}

interface FileProps {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
  readonly onOpen: () => void;
}

/**
 * The whole file opens the preview; it is one button under its content, so the actions drawn on
 * top stay separate buttons. Space and Enter open it at once, before any other key handling.
 */
function OpenCover({ attachment, onOpen }: Omit<FileProps, "message">) {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    onOpen();
  };
  return (
    <button
      type="button"
      onClick={onOpen}
      onKeyDown={onKeyDown}
      aria-label={`Preview ${displayFileName(attachment.fileName)}`}
      className="absolute inset-0 rounded-[inherit] outline-none focus-visible:outline-2"
      data-attachment-open={attachment.id}
    />
  );
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
        className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) before:absolute before:-inset-1 before:content-[''] hover:bg-chip hover:text-fg focus-visible:bg-chip active:[scale:var(--motion-press-icon-scale)]"
      >
        {children}
      </button>
    </Tooltip>
  );
}

function FileName({ attachment }: { readonly attachment: AttachmentMeta }) {
  const name = displayFileName(attachment.fileName);
  return (
    <span
      className="truncate text-file-name font-medium text-fg-body"
      title={name}
      data-file-name=""
    >
      {name}
    </span>
  );
}

function usePictureState() {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  return {
    attempt,
    failed,
    onLoadChange: (load: PictureLoad) => setFailed(load === "failed"),
    retry: () => {
      setFailed(false);
      setAttempt((current) => current + 1);
    },
  };
}

/** A PDF or document: the top of its first page on a soft plate, with its name and actions. */
function PagePlate({ message, attachment, onOpen }: FileProps) {
  const status = useFileStatus(message, attachment);
  const picture = usePictureState();
  const shownStatus =
    picture.failed && status === null ? { _tag: "pictureFailed" as const } : status;
  return (
    <div
      className="relative flex flex-col gap-3 rounded-plate bg-soft p-4"
      data-attachment="page"
      {...attachmentDragProps(message, attachment.id)}
    >
      <OpenCover attachment={attachment} onOpen={onOpen} />
      <div className="pointer-events-none flex h-page-clip justify-center overflow-hidden rounded-clip">
        <div className="w-page max-w-full shrink-0 overflow-hidden rounded-page bg-paper">
          <AttachmentPicture
            url={attachmentPictureUrl(message, attachment, "page")}
            attempt={picture.attempt}
            onLoadChange={picture.onLoadChange}
            className="block w-full"
          />
        </div>
      </div>
      <FileFooter
        message={message}
        attachment={attachment}
        meta={
          <FileMeta
            description={fileDescription(attachment)}
            status={shownStatus}
            onRetry={retryOf(shownStatus, message, attachment, picture.retry)}
          />
        }
      />
    </div>
  );
}

function FileFooter({
  message,
  attachment,
  meta,
}: {
  readonly message: MessageRef;
  readonly attachment: AttachmentMeta;
  readonly meta: ReactNode;
}) {
  return (
    <div className="pointer-events-none flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col">
        <FileName attachment={attachment} />
        {meta}
      </div>
      <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
        <ActionButton
          label="Save to Downloads"
          onClick={() => void saveAttachments(message, [attachment])}
        >
          <DownloadIcon {...ICON} />
        </ActionButton>
        <ActionButton
          label="Open in another app"
          onClick={() => void openInAnotherApp(message, attachment)}
        >
          <ArrowUpRightIcon {...ICON} />
        </ActionButton>
      </div>
    </div>
  );
}

function TextLines({
  format,
  lines,
  rows: givenRows,
  delimiter,
}: {
  readonly format: TextFormat;
  readonly lines: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>> | undefined;
  readonly delimiter: TableDelimiter | null;
}) {
  if (format === "table") {
    const rows = givenRows ?? readTableRecords(lines.join("\n"), FIRST_ROWS, delimiter).rows;
    const columns = Math.max(1, ...rows.map((row) => row.length));
    return (
      <div
        className="grid text-code tabular text-fg-body"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {withPlaceKeys(rows, "row").map((row, rowIndex) =>
          withPlaceKeys(
            Array.from({ length: columns }, (_, column) => row.value[column] ?? ""),
            row.key,
          ).map((cell) => (
            <span
              key={cell.key}
              className={cn(
                "h-text-line truncate pr-4",
                rowIndex === 0 ? "font-medium text-fg" : undefined,
              )}
            >
              {cell.value}
            </span>
          )),
        )}
      </div>
    );
  }
  return (
    <div className={cn("text-code text-fg-body", format === "code" ? "font-mono" : "font-sans")}>
      {withPlaceKeys(lines, "line").map((line) => (
        <div key={line.key} className="h-text-line truncate whitespace-pre">
          {line.value === "" ? " " : line.value}
        </div>
      ))}
    </div>
  );
}

/** A text file: its first lines, in the same kind of plate as a page. */
function TextPlate({ message, attachment, onOpen }: FileProps) {
  const status = useFileStatus(message, attachment);
  const preview = attachment.preview;
  if (preview?._tag !== "text") return null;
  return (
    <div
      className="relative flex flex-col gap-3 rounded-plate bg-soft p-4"
      data-attachment="text"
      {...attachmentDragProps(message, attachment.id)}
    >
      <OpenCover attachment={attachment} onOpen={onOpen} />
      <div className="pointer-events-none overflow-hidden rounded-clip bg-ground px-4 py-3">
        <TextLines
          format={preview.format}
          lines={preview.firstLines}
          rows={preview.firstRows}
          delimiter={declaredDelimiter(attachment.fileName, attachment.mimeType)}
        />
      </div>
      <FileFooter
        message={message}
        attachment={attachment}
        meta={
          <FileMeta
            description={fileDescription(attachment)}
            status={status}
            onRetry={retryOf(status, message, attachment)}
          />
        }
      />
    </div>
  );
}

/** Anything that cannot be shown: a quiet row with its type, name, size and Save. */
function FileRow({ message, attachment, onOpen }: FileProps) {
  const status = useFileStatus(message, attachment);
  const ready = attachment.isDownloaded;
  return (
    <div
      className="relative flex h-file-row items-center gap-3 rounded-file-row bg-soft pr-2 pl-3.5"
      data-attachment={ready ? "row" : "not-downloaded"}
      {...(ready ? attachmentDragProps(message, attachment.id) : {})}
    >
      <OpenCover attachment={attachment} onOpen={onOpen} />
      <span className="pointer-events-none shrink-0 rounded-type-label bg-chip px-1.5 py-0.75 text-type-label text-icon">
        {fileTypeLabel(attachment)}
      </span>
      <span
        className="pointer-events-none min-w-0 flex-1 truncate text-file-name font-medium text-fg-body"
        title={displayFileName(attachment.fileName)}
      >
        {displayFileName(attachment.fileName)}
      </span>
      <FileMeta
        className="pointer-events-none max-w-[55%] shrink-0"
        description={ready ? fileDescription(attachment) : formatFileSize(attachment.size)}
        status={status}
        notOnThisMac={!ready}
        onRetry={retryOf(status, message, attachment)}
      />
      {ready ? (
        <ActionButton
          label="Save to Downloads"
          onClick={() => void saveAttachments(message, [attachment])}
        >
          <DownloadIcon {...ICON} />
        </ActionButton>
      ) : (
        <span className="size-7 shrink-0" />
      )}
    </div>
  );
}

interface PictureLayout {
  readonly size: AttachmentPictureSize;
  readonly boxStyle: (attachment: AttachmentMeta) => CSSProperties;
}

const DEFAULT_RATIO = 4 / 3;

function ratioOf(attachment: AttachmentMeta): number {
  return pictureRatio(attachment) ?? DEFAULT_RATIO;
}

function pairShareOf(attachment: AttachmentMeta): number {
  return Math.min(3, Math.max(0.5, ratioOf(attachment)));
}

function naturalWidth(attachment: AttachmentMeta): number | null {
  const preview = attachment.preview;
  return preview?._tag === "picture" ? preview.width : null;
}

/** One picture is shown large, no wider than it is and no taller than the cap. */
const SINGLE: PictureLayout = {
  size: 1200,
  boxStyle: (attachment) => {
    const ratio = ratioOf(attachment);
    const natural = naturalWidth(attachment);
    const cap = `calc(var(--spacing-single-picture) * ${ratio})`;
    return {
      aspectRatio: String(ratio),
      width: natural === null ? `min(100%, ${cap})` : `min(100%, ${cap}, ${natural}px)`,
    };
  },
};

/** Two pictures share one row at one height, each as wide as its shape asks. */
const PAIR: PictureLayout = {
  size: 800,
  boxStyle: (attachment) => ({ aspectRatio: String(ratioOf(attachment)), width: "100%" }),
};

function PictureTile({
  message,
  attachment,
  onOpen,
  layout,
  grid,
}: FileProps & { readonly layout: PictureLayout; readonly grid: boolean }) {
  const status = useFileStatus(message, attachment);
  const picture = usePictureState();
  const shownStatus =
    picture.failed && status === null ? { _tag: "pictureFailed" as const } : status;
  const known = pictureRatio(attachment) !== null;
  return (
    <div
      className="relative flex min-w-0 flex-col gap-2"
      data-attachment="picture"
      {...attachmentDragProps(message, attachment.id)}
    >
      <OpenCover attachment={attachment} onOpen={onOpen} />
      <div
        className={cn(
          "pointer-events-none overflow-hidden rounded-row bg-soft",
          grid && "aspect-[4/3] w-full",
        )}
        style={grid ? undefined : layout.boxStyle(attachment)}
      >
        <AttachmentPicture
          url={attachmentPictureUrl(message, attachment, grid ? 400 : layout.size)}
          attempt={picture.attempt}
          onLoadChange={picture.onLoadChange}
          className={cn("size-full", grid || known ? "object-cover" : "object-contain")}
        />
      </div>
      <div className="pointer-events-none flex min-w-0 flex-col">
        <FileName attachment={attachment} />
        <FileMeta
          description={formatFileSize(attachment.size)}
          status={shownStatus}
          onRetry={retryOf(shownStatus, message, attachment, picture.retry)}
        />
      </div>
    </div>
  );
}

function Pictures({
  message,
  pictures,
  onOpen,
}: {
  readonly message: MessageRef;
  readonly pictures: ReadonlyArray<AttachmentMeta>;
  readonly onOpen: (attachment: AttachmentMeta) => void;
}) {
  if (pictures.length === 0) return null;
  if (pictures.length === 1) {
    const [only] = pictures;
    if (only === undefined) return null;
    return (
      <PictureTile
        message={message}
        attachment={only}
        onOpen={() => onOpen(only)}
        layout={SINGLE}
        grid={false}
      />
    );
  }
  if (pictures.length === 2) {
    const ratios = pictures.reduce((sum, picture) => sum + pairShareOf(picture), 0);
    return (
      <div
        className="flex gap-3"
        style={{ width: `min(100%, calc(var(--spacing-pair-picture) * ${ratios} + 12px))` }}
        data-attachment-pictures="pair"
      >
        {pictures.map((picture) => (
          <div
            key={picture.id}
            className="min-w-0"
            style={{ flex: `${pairShareOf(picture)} 1 0%` }}
          >
            <PictureTile
              message={message}
              attachment={picture}
              onOpen={() => onOpen(picture)}
              layout={PAIR}
              grid={false}
            />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div
      className="grid grid-cols-[repeat(auto-fill,minmax(min(var(--spacing-picture-tile),100%),1fr))] gap-x-3 gap-y-4"
      data-attachment-pictures="grid"
    >
      {pictures.map((picture) => (
        <PictureTile
          key={picture.id}
          message={message}
          attachment={picture}
          onOpen={() => onOpen(picture)}
          layout={PAIR}
          grid
        />
      ))}
    </div>
  );
}

function CountLine({
  message,
  attachments,
}: {
  readonly message: MessageRef;
  readonly attachments: ReadonlyArray<AttachmentMeta>;
}) {
  const total = attachments.reduce((sum, attachment) => sum + attachment.size, 0);
  const canSave = attachments.some((attachment) => attachment.isDownloaded);
  return (
    <div className="flex items-center justify-between gap-3" data-attachment-count="">
      <span className="tabular min-w-0 truncate text-label text-secondary">
        {attachments.length.toLocaleString()} attachments · {formatFileSize(total)}
      </span>
      {canSave ? (
        <button
          type="button"
          onClick={() => void saveAttachments(message, attachments)}
          className="-mr-1.5 flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-button px-1.5 text-label font-medium text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft hover:text-fg focus-visible:bg-soft active:[scale:var(--motion-press-scale)]"
          data-save-all=""
        >
          <DownloadIcon size={15} strokeWidth={2.2} aria-hidden="true" />
          Save all
        </button>
      ) : null}
    </div>
  );
}

/**
 * A message's files below its body, shown as what they are: pictures as pictures, the top of a
 * PDF's first page, the first lines of text, and a quiet row for anything else. Every size is
 * known before the message is shown, so pictures paint into kept space and nothing moves.
 * Any of them opens the preview.
 */
export function MessageAttachments({
  summary,
  attachments,
}: {
  readonly summary: MessageSummary;
  readonly attachments: ReadonlyArray<AttachmentMeta>;
}) {
  const shown = orderedAttachments(attachments.filter((attachment) => !attachment.isInline));
  if (shown.length === 0) return null;
  const message = refOf(summary);
  const open = (attachment: AttachmentMeta) =>
    openAttachmentPreview({
      conversationId: summary.conversationId,
      message,
      attachments: shown,
      index: shown.indexOf(attachment),
    });
  const pictures = shown.filter((attachment) => shownAs(attachment) === "picture");
  return (
    <section
      className="flex flex-col gap-4 pt-6.5"
      data-attachments=""
      data-attachments-of={messageRefKey(message)}
      aria-label="Attachments"
    >
      {shown.length > 1 ? <CountLine message={message} attachments={shown} /> : null}
      {shown.map((attachment) => {
        const props = { message, attachment, onOpen: () => open(attachment) };
        switch (shownAs(attachment)) {
          case "page":
            return <PagePlate key={attachment.id} {...props} />;
          case "text":
            return <TextPlate key={attachment.id} {...props} />;
          case "row":
            return <FileRow key={attachment.id} {...props} />;
          case "picture":
            return attachment === pictures[0] ? (
              <Pictures key="pictures" message={message} pictures={pictures} onOpen={open} />
            ) : null;
        }
      })}
    </section>
  );
}
