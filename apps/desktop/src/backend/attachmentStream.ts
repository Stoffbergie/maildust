// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- Streams raw attachments from the local server on Electron IPC callbacks outside an Effect runtime.
import * as NodeFS from "node:fs";
import * as NodeStream from "node:stream";
import { pipeline } from "node:stream/promises";
import type * as NodeStreamWeb from "node:stream/web";

import {
  ATTACHMENT_FILENAME_HEADER,
  ATTACHMENT_RAW_PATH,
  ATTACHMENT_ROUTE_PARAMS,
  type AttachmentId,
  type DesktopServerConnection,
  type MessageRef,
} from "@maildust/contracts";

export interface RawAttachmentStream {
  readonly fileName: string;
  readonly body: ReadableStream<Uint8Array>;
}

function attachmentRawUrl(
  connection: DesktopServerConnection,
  message: MessageRef,
  attachmentId: AttachmentId,
): URL {
  const url = new URL(connection.socketUrl);
  url.protocol = url.protocol === "wss:" ? "https:" : "http:";
  url.pathname = ATTACHMENT_RAW_PATH;
  url.searchParams.set(ATTACHMENT_ROUTE_PARAMS.messageId, message.id);
  url.searchParams.set(ATTACHMENT_ROUTE_PARAMS.messageKey, message.key);
  url.searchParams.set(ATTACHMENT_ROUTE_PARAMS.mailboxId, message.mailboxId);
  url.searchParams.set(ATTACHMENT_ROUTE_PARAMS.attachmentId, attachmentId);
  return url;
}

function decodeHeaderFileName(value: string | null): string {
  if (value === null || value === "") return "attachment";
  try {
    const decoded = decodeURIComponent(value);
    return decoded === "" ? "attachment" : decoded;
  } catch {
    return "attachment";
  }
}

/** Fetches raw attachment bytes from the local server as a byte stream, avoiding JSON/base64 copies. */
export async function fetchRawAttachment(
  connection: DesktopServerConnection,
  message: MessageRef,
  attachmentId: AttachmentId,
): Promise<RawAttachmentStream | null> {
  const response = await fetch(attachmentRawUrl(connection, message, attachmentId), {
    redirect: "error",
  }).catch(() => null);
  if (response === null || !response.ok || response.body === null) {
    await response?.body?.cancel().catch(() => undefined);
    return null;
  }
  return {
    fileName: decodeHeaderFileName(response.headers.get(ATTACHMENT_FILENAME_HEADER)),
    body: response.body,
  };
}

/** Pipes a fetched attachment stream into a writable file stream. */
export async function pipeAttachmentStream(
  body: ReadableStream<Uint8Array>,
  destination: NodeFS.WriteStream,
): Promise<void> {
  await pipeline(
    NodeStream.Readable.fromWeb(body as NodeStreamWeb.ReadableStream<Uint8Array>),
    destination,
  );
}

/** Streams an attachment into a newly created file path, removing the partial file on failure. */
export async function writeStreamToPath(
  body: ReadableStream<Uint8Array>,
  path: string,
  mode: number,
): Promise<void> {
  try {
    await pipeAttachmentStream(body, NodeFS.createWriteStream(path, { flags: "wx", mode }));
  } catch (error) {
    await NodeFS.promises.unlink(path).catch(() => undefined);
    throw error;
  }
}
