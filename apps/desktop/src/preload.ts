import type {
  AttachmentId,
  DesktopAttachmentToSave,
  DesktopAttachmentMode,
  DesktopBridge,
  DesktopCommandLineTool,
  DesktopComposeLink,
  DesktopLaunchAtLogin,
  DesktopLocalFileResult,
  DesktopMailLinkHandler,
  DesktopMessageLinkTarget,
  DesktopOpenedFile,
  DesktopServerConnection,
  DesktopSettingsPane,
  DesktopUnsubscribe,
  DesktopUpdateState,
  DesktopWindowActivity,
  MessageRef,
} from "@maildust/contracts";
import { contextBridge, ipcRenderer } from "electron";

import { linkForTarget } from "@maildust/shared/messageLinkFormat";
import {
  APP_UPDATE_STATE_CHANNEL,
  CHECK_FOR_APP_UPDATES_CHANNEL,
  COMPOSE_LINK_CHANNEL,
  COPY_MESSAGE_LINK_CHANNEL,
  GET_APP_UPDATE_STATE_CHANNEL,
  GET_COMMAND_LINE_TOOL_CHANNEL,
  GET_LATEST_DOWNLOAD_CHANNEL,
  GET_LATEST_SCREENSHOT_CHANNEL,
  GET_LAUNCH_AT_LOGIN_CHANNEL,
  GET_MAIL_LINK_HANDLER_CHANNEL,
  GET_SERVER_CONNECTION_CHANNEL,
  INBOUND_LISTENING_CHANNEL,
  INSTALL_APP_UPDATE_CHANNEL,
  LINK_COMMAND_LINE_TOOL_CHANNEL,
  MAKE_DEFAULT_MAIL_LINK_HANDLER_CHANNEL,
  MESSAGE_LINK_CHANNEL,
  OPEN_ATTACHMENT_CHANNEL,
  OPEN_EXTERNAL_CHANNEL,
  OPEN_FILES_CHANNEL,
  OPEN_SYSTEM_SETTINGS_CHANNEL,
  READ_UI_STATE_CHANNEL,
  RELAUNCH_CHANNEL,
  REPORT_KEEP_WINDOW_ALIVE_CHANNEL,
  SET_LAUNCH_AT_LOGIN_CHANNEL,
  START_ATTACHMENT_DRAG_CHANNEL,
  SAVE_ATTACHMENTS_CHANNEL,
  SHOW_SAVED_ATTACHMENT_CHANNEL,
  WINDOW_ACTIVITY_CHANNEL,
  WRITE_UI_STATE_CHANNEL,
} from "./ipc/channels.ts";
import { makeNotificationBridge } from "./notifications/notificationBridge.ts";
import { unsubscribePageBridge } from "./unsubscribe/unsubscribeBridge.ts";

/**
 * Listens for something the main process hands the UI. The main process holds items until the
 * first listener on a channel arrives and is told when the last one leaves.
 */
function listenInbound<Payload>(
  channel: string,
  listener: (payload: Payload) => void,
): DesktopUnsubscribe {
  const handle = (_event: Electron.IpcRendererEvent, payload: Payload) => listener(payload);
  ipcRenderer.on(channel, handle);
  ipcRenderer.send(INBOUND_LISTENING_CHANNEL, channel, true);
  return () => {
    ipcRenderer.removeListener(channel, handle);
    if (ipcRenderer.listenerCount(channel) === 0) {
      ipcRenderer.send(INBOUND_LISTENING_CHANNEL, channel, false);
    }
  };
}

let lastWindowActivity: DesktopWindowActivity | null = null;
const windowActivityListeners = new Set<(activity: DesktopWindowActivity) => void>();

ipcRenderer.on(
  WINDOW_ACTIVITY_CHANNEL,
  (_event: Electron.IpcRendererEvent, activity: DesktopWindowActivity) => {
    lastWindowActivity = activity;
    for (const listener of windowActivityListeners) listener(activity);
  },
);

let lastAppUpdateState: DesktopUpdateState | null = null;
const appUpdateListeners = new Set<(state: DesktopUpdateState) => void>();

ipcRenderer.on(
  APP_UPDATE_STATE_CHANNEL,
  (_event: Electron.IpcRendererEvent, updateState: DesktopUpdateState) => {
    lastAppUpdateState = updateState;
    for (const listener of appUpdateListeners) listener(updateState);
  },
);

const bridge: DesktopBridge = {
  getServerConnection: () =>
    ipcRenderer.sendSync(GET_SERVER_CONNECTION_CHANNEL) as DesktopServerConnection | null,
  openExternal: (url: string) => ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
  openAttachment: (
    file: DesktopAttachmentToSave & { readonly fileName?: string },
    mode: DesktopAttachmentMode,
  ) => ipcRenderer.invoke(OPEN_ATTACHMENT_CHANNEL, file, mode),
  openSystemSettings: (pane: DesktopSettingsPane) =>
    ipcRenderer.invoke(OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
  relaunch: () => ipcRenderer.send(RELAUNCH_CHANNEL),

  onComposeLink: (listener) => listenInbound<DesktopComposeLink>(COMPOSE_LINK_CHANNEL, listener),
  getMailLinkHandler: () =>
    ipcRenderer.invoke(GET_MAIL_LINK_HANDLER_CHANNEL) as Promise<DesktopMailLinkHandler>,
  makeDefaultMailLinkHandler: () =>
    ipcRenderer.invoke(MAKE_DEFAULT_MAIL_LINK_HANDLER_CHANNEL) as Promise<DesktopMailLinkHandler>,

  readUiState: (key: string) => ipcRenderer.sendSync(READ_UI_STATE_CHANNEL, key) as unknown,
  writeUiState: (key: string, value: unknown) =>
    ipcRenderer.send(WRITE_UI_STATE_CHANNEL, key, value),

  getLaunchAtLogin: () =>
    ipcRenderer.invoke(GET_LAUNCH_AT_LOGIN_CHANNEL) as Promise<DesktopLaunchAtLogin>,
  setLaunchAtLogin: (enabled: boolean) =>
    ipcRenderer.invoke(SET_LAUNCH_AT_LOGIN_CHANNEL, enabled) as Promise<DesktopLaunchAtLogin>,

  getCommandLineTool: () =>
    ipcRenderer.invoke(GET_COMMAND_LINE_TOOL_CHANNEL) as Promise<DesktopCommandLineTool>,
  linkCommandLineTool: () =>
    ipcRenderer.invoke(LINK_COMMAND_LINE_TOOL_CHANNEL) as Promise<DesktopCommandLineTool>,

  createMessageLink: (target: DesktopMessageLinkTarget) => linkForTarget(target),
  copyMessageLink: (target: DesktopMessageLinkTarget, title: string) =>
    ipcRenderer.invoke(COPY_MESSAGE_LINK_CHANNEL, target, title) as Promise<string | null>,
  onMessageLink: (listener) =>
    listenInbound<DesktopMessageLinkTarget>(MESSAGE_LINK_CHANNEL, listener),

  getLatestScreenshot: () =>
    ipcRenderer.invoke(GET_LATEST_SCREENSHOT_CHANNEL) as Promise<DesktopLocalFileResult>,
  getLatestDownload: () =>
    ipcRenderer.invoke(GET_LATEST_DOWNLOAD_CHANNEL) as Promise<DesktopLocalFileResult>,

  startAttachmentDrag: (message: MessageRef, attachmentId: AttachmentId) =>
    ipcRenderer.invoke(START_ATTACHMENT_DRAG_CHANNEL, message, attachmentId) as Promise<boolean>,
  saveAttachments: (files: ReadonlyArray<DesktopAttachmentToSave>) =>
    ipcRenderer.invoke(SAVE_ATTACHMENTS_CHANNEL, files) as Promise<ReadonlyArray<string | null>>,
  showSavedAttachment: (path: string) =>
    ipcRenderer.invoke(SHOW_SAVED_ATTACHMENT_CHANNEL, path) as Promise<boolean>,

  onOpenFiles: (listener) =>
    listenInbound<ReadonlyArray<DesktopOpenedFile>>(OPEN_FILES_CHANNEL, listener),
  onWindowActivity: (listener) => {
    windowActivityListeners.add(listener);
    if (lastWindowActivity !== null) listener(lastWindowActivity);
    return () => {
      windowActivityListeners.delete(listener);
    };
  },
  reportKeepWindowAlive: (keepAlive: boolean) =>
    ipcRenderer.send(REPORT_KEEP_WINDOW_ALIVE_CHANNEL, keepAlive),
  getAppUpdateState: () =>
    ipcRenderer.invoke(GET_APP_UPDATE_STATE_CHANNEL) as Promise<DesktopUpdateState>,
  onAppUpdateState: (listener) => {
    appUpdateListeners.add(listener);
    if (lastAppUpdateState !== null) listener(lastAppUpdateState);
    return () => {
      appUpdateListeners.delete(listener);
    };
  },
  checkForAppUpdates: () =>
    ipcRenderer.invoke(CHECK_FOR_APP_UPDATES_CHANNEL) as Promise<DesktopUpdateState>,
  installAppUpdate: () => ipcRenderer.invoke(INSTALL_APP_UPDATE_CHANNEL) as Promise<boolean>,
  ...unsubscribePageBridge,
  ...makeNotificationBridge(listenInbound),
};

contextBridge.exposeInMainWorld("maildustDesktop", bridge);
