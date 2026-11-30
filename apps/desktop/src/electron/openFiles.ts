// @effect-diagnostics globalTimers:off -- Finder hands over a drop one file at a time; a short timer gathers them.
import type { DesktopOpenedFile } from "@mailbridge/contracts";
import * as Electron from "electron";

import { OPEN_FILES_CHANNEL } from "../ipc/channels.ts";
import { deliverInbound } from "./inbound.ts";
import { readLocalFile } from "./localFiles.ts";

/** Finder sends one event per file of a drop; files this close together start one message. */
const BATCH_MILLIS = 150;
const MAX_FILES_PER_MESSAGE = 50;

let batch: Array<string> = [];
let timer: ReturnType<typeof setTimeout> | null = null;

async function deliverBatch(): Promise<void> {
  timer = null;
  const paths = batch.slice(0, MAX_FILES_PER_MESSAGE);
  batch = [];
  const files: Array<DesktopOpenedFile> = [];
  for (const path of paths) {
    const result = await readLocalFile(path);
    if (result._tag !== "notFound") files.push(result);
  }
  if (files.length > 0) deliverInbound(OPEN_FILES_CHANNEL, files);
}

/** Opens one file dropped on the Dock icon or opened with Mailbridge, as part of a new message. */
function routeOpenedFile(path: string): void {
  batch.push(path);
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => void deliverBatch(), BATCH_MILLIS);
}

/**
 * Files dropped on the Dock icon or sent with Finder's Open With start a new message with them
 * attached. Must run before ready: macOS hands over the files that launched the app straight away.
 */
export function handleOpenFiles(): void {
  Electron.app.on("open-file", (event, path) => {
    event.preventDefault();
    routeOpenedFile(path);
  });
}
