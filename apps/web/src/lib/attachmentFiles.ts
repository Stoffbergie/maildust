import {
  ATTACHMENT_FILE_PATH,
  ATTACHMENT_PAGE_SIZE,
  ATTACHMENT_PICTURE_PATH,
  ATTACHMENT_PICTURE_SIZE_PARAM,
  ATTACHMENT_ROUTE_PARAMS,
  type AttachmentMeta,
  type AttachmentPictureSize,
  type MessageRef,
} from "@mailbridge/contracts";

import { resolveServerUrl } from "../rpc/connection";
import { formatFileSize } from "./utils";

const MAX_TYPE_LABEL_LENGTH = 4;
const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g;

function routeParams(message: MessageRef, attachment: AttachmentMeta): Record<string, string> {
  return {
    [ATTACHMENT_ROUTE_PARAMS.messageId]: message.id,
    [ATTACHMENT_ROUTE_PARAMS.messageKey]: message.key,
    [ATTACHMENT_ROUTE_PARAMS.mailboxId]: message.mailboxId,
    [ATTACHMENT_ROUTE_PARAMS.attachmentId]: attachment.id,
  };
}

/** A small picture of an attachment: a photo at one of the made sizes, or a first page. */
export function attachmentPictureUrl(
  message: MessageRef,
  attachment: AttachmentMeta,
  size: AttachmentPictureSize | typeof ATTACHMENT_PAGE_SIZE,
): string | null {
  return resolveServerUrl(ATTACHMENT_PICTURE_PATH, {
    ...routeParams(message, attachment),
    [ATTACHMENT_PICTURE_SIZE_PARAM]: String(size),
  });
}

/** The attachment in the form the preview shows: a picture, a PDF or plain text. */
export function attachmentFileUrl(message: MessageRef, attachment: AttachmentMeta): string | null {
  return resolveServerUrl(ATTACHMENT_FILE_PATH, routeParams(message, attachment));
}

/**
 * A file name as it is safe to show: the last part of any path a sender put in it, with no
 * control or direction-changing characters that could make it read as something else.
 */
export function displayFileName(fileName: string): string {
  const lastPart = fileName
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "")
    .at(-1);
  const cleaned = (lastPart ?? "").replace(HIDDEN_CHARACTERS, "").trim();
  return cleaned === "" ? "Attachment" : cleaned;
}

function extensionOf(fileName: string): string {
  const name = displayFileName(fileName);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1);
}

/** A short type label for a file that cannot be shown, such as "DWG" or "ZIP". */
export function fileTypeLabel(attachment: AttachmentMeta): string {
  const extension = extensionOf(attachment.fileName).toUpperCase();
  if (
    extension !== "" &&
    extension.length <= MAX_TYPE_LABEL_LENGTH &&
    /^[A-Z0-9]+$/.test(extension)
  ) {
    return extension;
  }
  const subtype = (attachment.mimeType.split("/")[1] ?? "").split(/[;+.-]/)[0]?.toUpperCase() ?? "";
  if (subtype !== "" && subtype.length <= MAX_TYPE_LABEL_LENGTH && subtype !== "OCTET")
    return subtype;
  return "FILE";
}

function pagesPhrase(pageCount: number): string {
  return pageCount === 1 ? "1 page" : `${pageCount} pages`;
}

/** The quiet line under a file's name: what it is and how large, such as "PDF · 3 pages · 184 KB". */
export function fileDescription(attachment: AttachmentMeta): string {
  const size = formatFileSize(attachment.size);
  const preview = attachment.preview;
  if (preview?._tag === "pdf") {
    if (preview.pageCount === null) return `PDF · ${size}`;
    return `PDF · ${pagesPhrase(preview.pageCount)} · ${size}`;
  }
  if (preview?._tag === "document") return `${preview.label} · ${size}`;
  return size;
}

/** Whether the server can make a picture of the attachment's first page. */
export function hasPagePicture(attachment: AttachmentMeta): boolean {
  const preview = attachment.preview;
  if (preview?._tag === "pdf") return true;
  return preview?._tag === "document" && preview.picture !== null;
}

export function isPicture(attachment: AttachmentMeta): boolean {
  return attachment.isDownloaded && attachment.preview?._tag === "picture";
}

/** The width over height a picture is shown at, or null when its size is not known. */
export function pictureRatio(attachment: AttachmentMeta): number | null {
  const preview = attachment.preview;
  if (preview?._tag !== "picture" || preview.width === null || preview.height === null) return null;
  return preview.width / preview.height;
}
