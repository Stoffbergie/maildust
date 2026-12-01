import * as Electron from "electron";

import {
  COMPOSE_LINK_CHANNEL,
  INBOUND_LISTENING_CHANNEL,
  MESSAGE_LINK_CHANNEL,
  OPEN_FILES_CHANNEL,
} from "../ipc/channels.ts";
import { OPEN_INBOX_CHANNEL } from "../notifications/channels.ts";
import {
  getMainWindow,
  isFromAppMainFrame,
  onMainWindowCreated,
  presentMainWindow,
} from "./mainWindow.ts";

/** Things that reach the app from macOS and are handed to the UI: links, opened files, notification clicks. */
export const INBOUND_CHANNELS = [
  COMPOSE_LINK_CHANNEL,
  MESSAGE_LINK_CHANNEL,
  OPEN_FILES_CHANNEL,
  OPEN_INBOX_CHANNEL,
];
export type InboundChannel = (typeof INBOUND_CHANNELS)[number];

const MAX_PENDING_PER_CHANNEL = 20;

const pending = new Map<InboundChannel, Array<unknown>>();
const listening = new Set<InboundChannel>();

function isInboundChannel(value: unknown): value is InboundChannel {
  return INBOUND_CHANNELS.some((channel) => channel === value);
}

function flush(channel: InboundChannel): void {
  const window = getMainWindow();
  const queued = pending.get(channel);
  if (window === null || queued === undefined) return;
  pending.delete(channel);
  for (const payload of queued) window.webContents.send(channel, payload);
}

/**
 * Hands something to the UI and brings the window forward. Until the UI listens on that channel,
 * which it may not yet at launch, the item waits for it.
 */
export function deliverInbound(channel: InboundChannel, payload: unknown): void {
  const queued = pending.get(channel) ?? [];
  queued.push(payload);
  pending.set(channel, queued.slice(-MAX_PENDING_PER_CHANNEL));
  presentMainWindow();
  if (listening.has(channel)) flush(channel);
}

/** The preload says when the UI starts and stops listening on a channel. Must run before ready. */
export function handleInboundListening(): void {
  Electron.ipcMain.on(
    INBOUND_LISTENING_CHANNEL,
    (event, channel: unknown, isListening: unknown) => {
      if (!isFromAppMainFrame(event) || !isInboundChannel(channel)) return;
      if (isListening !== true) {
        listening.delete(channel);
        return;
      }
      listening.add(channel);
      flush(channel);
    },
  );
  onMainWindowCreated((window) => {
    listening.clear();
    window.webContents.on("did-start-navigation", (navigation) => {
      if (navigation.isMainFrame && !navigation.isSameDocument) listening.clear();
    });
    window.on("closed", () => listening.clear());
  });
}
