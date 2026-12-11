// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off -- Inspects the installed app bundle and bridges electron-updater in Electron main.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { DesktopUpdateState } from "@maildust/contracts";
import * as Electron from "electron";
import { autoUpdater } from "electron-updater";

import { canChangeSystemIntegration } from "../electron/hiddenVerification.ts";
import { getMainWindow } from "../electron/mainWindow.ts";
import {
  APP_UPDATE_STATE_CHANNEL,
  CHECK_FOR_APP_UPDATES_CHANNEL,
  GET_APP_UPDATE_STATE_CHANNEL,
  INSTALL_APP_UPDATE_CHANNEL,
} from "../ipc/channels.ts";
import { createUpdateFileLogger, type UpdateLogger } from "./updateLogger.ts";
import {
  initialUpdateState,
  onCheckStarted,
  onDownloadProgress,
  onUpdateAvailable,
  onUpdateDownloaded,
  onUpdateError,
  onUpdateNotAvailable,
} from "./updateState.ts";

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

const STARTUP_CHECK_DELAY_MILLIS = 20_000;
const POLL_INTERVAL_MILLIS = 4 * 60 * 60 * 1000;
const CODESIGN_TIMEOUT_MILLIS = 5_000;

export function appBundlePathFromExecutable(executablePath: string): string | null {
  let current = executablePath;
  while (true) {
    if (current.endsWith(".app")) return current;
    const parent = NodePath.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function isDeveloperIdCodesignOutput(output: string): boolean {
  return /^Authority=Developer ID Application:/m.test(output);
}

function checkDeveloperIdSignature(bundlePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "codesign",
      ["-dvv", bundlePath],
      { timeout: CODESIGN_TIMEOUT_MILLIS },
      (error, stdout, stderr) => {
        if (error !== null) {
          resolve(false);
          return;
        }
        resolve(isDeveloperIdCodesignOutput(`${stdout}\n${stderr}`));
      },
    );
  });
}

async function resolveDisabledReason(): Promise<string | null> {
  if (!canChangeSystemIntegration()) return "Only in the installed app";
  const updateConfigPath = NodePath.join(process.resourcesPath, "app-update.yml");
  if (!NodeFS.existsSync(updateConfigPath)) {
    return "Automatic updates are not configured in this build";
  }
  if (process.platform === "darwin") {
    const bundlePath = appBundlePathFromExecutable(Electron.app.getPath("exe"));
    if (bundlePath === null || !(await checkDeveloperIdSignature(bundlePath))) {
      return "Automatic updates require a signed release build";
    }
  }
  return null;
}

function shortErrorMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return firstLine === "" ? "Could not check for updates." : firstLine;
}

/**
 * Coordinates background GitHub Release checks, differential downloads, and quit-and-install via
 * `electron-updater` (Squirrel.Mac on macOS). Stays completely dormant in development or unsigned
 * builds so there is zero wasted network traffic or noisy signature errors.
 */
export function handleAppUpdates(isTrustedSender: IsTrustedSender): () => void {
  const currentVersion = Electron.app.getVersion();
  let state: DesktopUpdateState = initialUpdateState(currentVersion);
  let enabled = false;
  let installStarted = false;
  let disposed = false;
  let logger: UpdateLogger | null = null;
  let inFlightCheck: Promise<DesktopUpdateState> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  function setState(next: DesktopUpdateState): DesktopUpdateState {
    if (next === state) return state;
    state = next;
    const window = getMainWindow();
    if (window !== null && !window.webContents.isDestroyed()) {
      window.webContents.send(APP_UPDATE_STATE_CHANNEL, state);
    }
    return state;
  }

  const onAvailable = (info: { readonly version: string }) => {
    logger?.info(`Update available: v${info.version}`);
    setState(onUpdateAvailable(state, info.version));
  };
  const onProgress = (info: { readonly percent: number }) => {
    setState(onDownloadProgress(state, info.percent));
  };
  const onDownloaded = (info: { readonly version: string }) => {
    logger?.info(`Update downloaded: v${info.version}`);
    setState(onUpdateDownloaded(state, info.version));
  };
  const onNotAvailable = () => {
    logger?.info("No update available");
    setState(onUpdateNotAvailable(state));
  };
  const onError = (error: Error) => {
    installStarted = false;
    console.error("[updates]", error);
    setState(onUpdateError(state, shortErrorMessage(error)));
  };

  async function runCheck(): Promise<DesktopUpdateState> {
    if (!enabled || disposed) return state;
    if (
      state.status === "downloaded" ||
      state.status === "downloading" ||
      state.status === "available"
    ) {
      return state;
    }
    if (inFlightCheck !== null) return inFlightCheck;
    setState(onCheckStarted(state));
    const check = autoUpdater
      .checkForUpdates()
      .then((result) => {
        void result?.downloadPromise?.catch((error: unknown) => {
          if (disposed || (state.status !== "available" && state.status !== "downloading")) return;
          console.error("[updates] download failed:", error);
          logger?.error(error);
          setState(onUpdateError(state, shortErrorMessage(error)));
        });
        return state;
      })
      .catch((error: unknown) => {
        if (disposed || state.status === "error") return state;
        console.error("[updates] check failed:", error);
        logger?.error(error);
        return setState(onUpdateError(state, shortErrorMessage(error)));
      })
      .finally(() => {
        inFlightCheck = null;
      });
    inFlightCheck = check;
    return check;
  }

  const initPromise = resolveDisabledReason().then((disabledReason) => {
    if (disposed) return state;
    if (disabledReason !== null) {
      return setState(initialUpdateState(currentVersion, disabledReason));
    }
    enabled = true;
    logger = createUpdateFileLogger(NodePath.join(Electron.app.getPath("logs"), "updates.log"));
    autoUpdater.logger = logger;
    logger.info(`Updater enabled for v${currentVersion}`);
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on("update-available", onAvailable);
    autoUpdater.on("download-progress", onProgress);
    autoUpdater.on("update-downloaded", onDownloaded);
    autoUpdater.on("update-not-available", onNotAvailable);
    autoUpdater.on("error", onError);

    startupTimer = setTimeout(() => {
      startupTimer = undefined;
      void runCheck();
    }, STARTUP_CHECK_DELAY_MILLIS);
    startupTimer.unref();

    pollTimer = setInterval(() => {
      void runCheck();
    }, POLL_INTERVAL_MILLIS);
    pollTimer.unref();

    return state;
  });

  Electron.ipcMain.handle(GET_APP_UPDATE_STATE_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return null;
    await initPromise;
    return state;
  });

  Electron.ipcMain.handle(CHECK_FOR_APP_UPDATES_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return null;
    await initPromise;
    return runCheck();
  });

  Electron.ipcMain.handle(INSTALL_APP_UPDATE_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return false;
    await initPromise;
    if (!enabled || state.status !== "downloaded" || installStarted) return false;
    installStarted = true;
    try {
      autoUpdater.quitAndInstall(false, true);
      return true;
    } catch (error: unknown) {
      installStarted = false;
      console.error("[updates] quitAndInstall failed:", error);
      logger?.error(error);
      setState(onUpdateError(state, shortErrorMessage(error)));
      return false;
    }
  });

  return () => {
    disposed = true;
    clearTimeout(startupTimer);
    clearInterval(pollTimer);
    startupTimer = undefined;
    pollTimer = undefined;
    if (enabled) {
      autoUpdater.removeListener("update-available", onAvailable);
      autoUpdater.removeListener("download-progress", onProgress);
      autoUpdater.removeListener("update-downloaded", onDownloaded);
      autoUpdater.removeListener("update-not-available", onNotAvailable);
      autoUpdater.removeListener("error", onError);
      autoUpdater.logger = null;
      logger = null;
    }
    Electron.ipcMain.removeHandler(GET_APP_UPDATE_STATE_CHANNEL);
    Electron.ipcMain.removeHandler(CHECK_FOR_APP_UPDATES_CHANNEL);
    Electron.ipcMain.removeHandler(INSTALL_APP_UPDATE_CHANNEL);
  };
}
