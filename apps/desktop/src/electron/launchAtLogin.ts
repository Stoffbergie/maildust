import type { DesktopLaunchAtLogin } from "@mailbridge/contracts";
import * as Electron from "electron";

import { GET_LAUNCH_AT_LOGIN_CHANNEL, SET_LAUNCH_AT_LOGIN_CHANNEL } from "../ipc/channels.ts";
import { canChangeSystemIntegration } from "./hiddenVerification.ts";

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

function readLaunchAtLogin(): DesktopLaunchAtLogin {
  if (!canChangeSystemIntegration()) {
    return { enabled: false, needsApproval: false, canChange: false };
  }
  const settings = Electron.app.getLoginItemSettings();
  return {
    enabled: settings.openAtLogin || settings.status === "enabled",
    needsApproval: settings.status === "requires-approval",
    canChange: true,
  };
}

/** True when macOS started the app as a login item, so it should start without a window. */
export function wasOpenedAtLogin(): boolean {
  if (!canChangeSystemIntegration()) return false;
  return Electron.app.getLoginItemSettings().wasOpenedAtLogin;
}

/** Lets the user choose to start Mailbridge with the Mac. Nothing is registered unless they do. */
export function handleLaunchAtLogin(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(GET_LAUNCH_AT_LOGIN_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    return readLaunchAtLogin();
  });
  Electron.ipcMain.handle(SET_LAUNCH_AT_LOGIN_CHANNEL, (event, enabled: unknown) => {
    if (!isTrustedSender(event) || typeof enabled !== "boolean") return null;
    if (canChangeSystemIntegration()) Electron.app.setLoginItemSettings({ openAtLogin: enabled });
    return readLaunchAtLogin();
  });
}
