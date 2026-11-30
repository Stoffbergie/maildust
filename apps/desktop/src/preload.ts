import type {
  DesktopAttachmentFile,
  DesktopAttachmentMode,
  DesktopBridge,
  DesktopServerConnection,
  DesktopSettingsPane,
} from "@mailbridge/contracts";
import { contextBridge, ipcRenderer } from "electron";

import {
  GET_SERVER_CONNECTION_CHANNEL,
  OPEN_ATTACHMENT_CHANNEL,
  OPEN_EXTERNAL_CHANNEL,
  OPEN_SYSTEM_SETTINGS_CHANNEL,
  RELAUNCH_CHANNEL,
} from "./ipc/channels.ts";
import { unsubscribePageBridge } from "./unsubscribe/unsubscribeBridge.ts";

const bridge: DesktopBridge = {
  getServerConnection: () =>
    ipcRenderer.sendSync(GET_SERVER_CONNECTION_CHANNEL) as DesktopServerConnection | null,
  openExternal: (url: string) => ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
  openAttachment: (file: DesktopAttachmentFile, mode: DesktopAttachmentMode) =>
    ipcRenderer.invoke(OPEN_ATTACHMENT_CHANNEL, file, mode),
  openSystemSettings: (pane: DesktopSettingsPane) =>
    ipcRenderer.invoke(OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
  relaunch: () => ipcRenderer.send(RELAUNCH_CHANNEL),
  ...unsubscribePageBridge,
};

contextBridge.exposeInMainWorld("mailbridgeDesktop", bridge);
