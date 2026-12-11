// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Coordinates fast pack-based macOS updates with full-zip fallback and atomic swap.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSPromises from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { DesktopUpdateState } from "@maildust/contracts";
import * as Electron from "electron";

import { canChangeSystemIntegration } from "../electron/hiddenVerification.ts";
import { getMainWindow } from "../electron/mainWindow.ts";
import {
  APP_UPDATE_STATE_CHANNEL,
  CHECK_FOR_APP_UPDATES_CHANNEL,
  GET_APP_UPDATE_STATE_CHANNEL,
  INSTALL_APP_UPDATE_CHANNEL,
} from "../ipc/channels.ts";
import { downloadFileResilient } from "./resilientDownload.ts";
import { createUpdateFileLogger, type UpdateLogger } from "./updateLogger.ts";
import {
  APP_BUNDLE_ID,
  applyUpdatePack,
  isVersionNewer,
  parseUpdateFeed,
  PINNED_CODESIGN_REQUIREMENT,
  type UpdateFeed,
} from "./updatePack.ts";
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

const RELEASE_OWNER = "Stoffbergie";
const RELEASE_REPO = "maildust";
const UPDATE_FEED_URL = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest/download/update-arm64.json`;

const STARTUP_CHECK_DELAY_MILLIS = 20_000;
const POLL_INTERVAL_MILLIS = 4 * 60 * 60 * 1000;
const FEED_TIMEOUT_MILLIS = 10_000;
const CODESIGN_TIMEOUT_MILLIS = 30_000;
const DITTO_TIMEOUT_MILLIS = 60_000;

interface StagedUpdate {
  readonly version: string;
  readonly stagedAppPath: string;
  readonly swapperPath: string;
}

interface UpdateHandoff {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly targetPath: string;
  readonly backupPath: string;
  readonly startedAt: string;
}

interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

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

function execCommand(
  command: string,
  args: ReadonlyArray<string>,
  timeout: number,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(command, args, { timeout }, (error, stdout, stderr) => {
      resolve({
        ok: error === null,
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
  });
}

async function checkDeveloperIdSignature(bundlePath: string): Promise<boolean> {
  const result = await execCommand("codesign", ["-dvv", bundlePath], CODESIGN_TIMEOUT_MILLIS);
  return result.ok && isDeveloperIdCodesignOutput(`${result.stdout}\n${result.stderr}`);
}

function isWritableOwnedBundle(bundlePath: string): boolean {
  try {
    const parentDir = NodePath.dirname(bundlePath);
    NodeFS.accessSync(parentDir, NodeFS.constants.W_OK);
    NodeFS.accessSync(bundlePath, NodeFS.constants.W_OK);
    if (typeof process.getuid === "function") {
      const stat = NodeFS.statSync(bundlePath);
      if (stat.uid !== process.getuid()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveUpdateTarget(): Promise<
  | { readonly enabled: true; readonly bundlePath: string }
  | { readonly enabled: false; readonly reason: string }
> {
  if (!canChangeSystemIntegration()) {
    return { enabled: false, reason: "Only in the installed app" };
  }
  if (process.platform !== "darwin") {
    return { enabled: false, reason: "Automatic updates are only available on macOS" };
  }
  const bundlePath = appBundlePathFromExecutable(Electron.app.getPath("exe"));
  if (bundlePath === null) {
    return { enabled: false, reason: "Could not locate installed app bundle" };
  }
  if (bundlePath.includes("/AppTranslocation/")) {
    return { enabled: false, reason: "Move Maildust to Applications to enable automatic updates" };
  }
  if (!(await checkDeveloperIdSignature(bundlePath))) {
    return { enabled: false, reason: "Automatic updates require a signed release build" };
  }
  if (!isWritableOwnedBundle(bundlePath)) {
    return {
      enabled: false,
      reason: "Download updates from maildust.stoff.dev or Homebrew (app folder is not writable)",
    };
  }
  return { enabled: true, bundlePath };
}

function shortErrorMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return firstLine === "" ? "Could not check for updates." : firstLine;
}

function resolveReleaseAssetUrl(version: string, fileName: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
    throw new Error(`Invalid release asset name: ${fileName}`);
  }
  return `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/download/v${version}/${fileName}`;
}

function electronFetch(input: string, init?: RequestInit): Promise<Response> {
  return Electron.net.fetch(input, init);
}

async function fetchUpdateFeed(signal: AbortSignal): Promise<UpdateFeed> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MILLIS);
  const onOuterAbort = () => controller.abort();
  signal.addEventListener("abort", onOuterAbort, { once: true });
  try {
    const response = await electronFetch(UPDATE_FEED_URL, {
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-cache",
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Update feed returned HTTP ${response.status}`);
    }
    const parsed: unknown = await response.json();
    const feed = parseUpdateFeed(parsed);
    if (feed === null) {
      throw new Error("Update feed payload is malformed");
    }
    return feed;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onOuterAbort);
  }
}

async function readStagedBundleMetadata(
  stagedAppPath: string,
): Promise<{ readonly bundleId: string; readonly version: string }> {
  const plistPath = NodePath.join(stagedAppPath, "Contents", "Info.plist");
  const result = await execCommand(
    "plutil",
    ["-convert", "json", "-o", "-", plistPath],
    CODESIGN_TIMEOUT_MILLIS,
  );
  if (!result.ok) {
    throw new Error(`Could not read staged Info.plist: ${result.stderr.trim()}`);
  }
  const parsed = JSON.parse(result.stdout) as {
    readonly CFBundleIdentifier?: unknown;
    readonly CFBundleShortVersionString?: unknown;
  };
  const bundleId = typeof parsed.CFBundleIdentifier === "string" ? parsed.CFBundleIdentifier : "";
  const version =
    typeof parsed.CFBundleShortVersionString === "string" ? parsed.CFBundleShortVersionString : "";
  return { bundleId, version };
}

function readBundleVersionSync(appPath: string): string | null {
  const plistPath = NodePath.join(appPath, "Contents", "Info.plist");
  try {
    const raw = NodeFS.readFileSync(plistPath, "utf8");
    const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(raw);
    if (match?.[1] !== undefined) return match[1].trim();
  } catch {}
  try {
    const res = NodeChildProcess.spawnSync("plutil", ["-convert", "json", "-o", "-", plistPath], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (res.status !== 0) return null;
    const parsed = JSON.parse(res.stdout) as { readonly CFBundleShortVersionString?: unknown };
    return typeof parsed.CFBundleShortVersionString === "string"
      ? parsed.CFBundleShortVersionString.trim()
      : null;
  } catch {
    return null;
  }
}

async function verifyStagedBundle(
  stagedAppPath: string,
  expectedVersion: string,
  currentVersion: string,
): Promise<void> {
  await execCommand(
    "xattr",
    ["-dr", "com.apple.quarantine", stagedAppPath],
    CODESIGN_TIMEOUT_MILLIS,
  );
  const metadata = await readStagedBundleMetadata(stagedAppPath);
  if (metadata.bundleId !== APP_BUNDLE_ID) {
    throw new Error(`Staged bundle identifier mismatch: ${metadata.bundleId}`);
  }
  if (metadata.version !== expectedVersion || !isVersionNewer(metadata.version, currentVersion)) {
    throw new Error(`Staged bundle version mismatch: ${metadata.version}`);
  }
  const verify = await execCommand(
    "codesign",
    ["--verify", "--deep", "--strict", "-R", PINNED_CODESIGN_REQUIREMENT, stagedAppPath],
    CODESIGN_TIMEOUT_MILLIS,
  );
  if (!verify.ok) {
    throw new Error(`Staged bundle signature verification failed: ${verify.stderr.trim()}`);
  }
  const swapperPath = NodePath.join(stagedAppPath, "Contents", "Resources", "cli", "maildust");
  if (!NodeFS.existsSync(swapperPath)) {
    throw new Error("Staged bundle is missing the update swapper binary");
  }
}

async function extractZipToStage(zipPath: string, stagedAppPath: string): Promise<void> {
  const extractDir = `${stagedAppPath}.extract`;
  await NodeFSPromises.rm(extractDir, { recursive: true, force: true });
  await NodeFSPromises.rm(stagedAppPath, { recursive: true, force: true });
  await NodeFSPromises.mkdir(extractDir, { recursive: true, mode: 0o755 });
  try {
    const result = await execCommand(
      "ditto",
      ["-x", "-k", zipPath, extractDir],
      DITTO_TIMEOUT_MILLIS,
    );
    if (!result.ok) {
      throw new Error(`Could not extract update archive: ${result.stderr.trim()}`);
    }
    const extractedApp = NodePath.join(extractDir, "Maildust.app");
    if (!NodeFS.existsSync(extractedApp)) {
      throw new Error("Update archive did not contain Maildust.app");
    }
    await NodeFSPromises.rename(extractedApp, stagedAppPath);
  } finally {
    await NodeFSPromises.rm(extractDir, { recursive: true, force: true });
  }
}

function writeJsonSynced(filePath: string, value: unknown): void {
  const payload = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  const fd = NodeFS.openSync(filePath, "w", 0o600);
  try {
    let written = 0;
    while (written < payload.length) {
      written += NodeFS.writeSync(fd, payload, written, payload.length - written, written);
    }
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function removePathQuietly(targetPath: string): void {
  void NodeFSPromises.rm(targetPath, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Coordinates fast, version-independent pack updates over GitHub Releases with Range-resuming
 * downloads, full-zip fallback, strict Developer ID signature verification, and atomic swap.
 */
export function handleAppUpdates(isTrustedSender: IsTrustedSender): () => void {
  const currentVersion = Electron.app.getVersion();
  const userDataDir = Electron.app.getPath("userData");
  const cacheDir = NodePath.join(userDataDir, "updates-cache");
  const handoffPath = NodePath.join(userDataDir, "update-handoff.json");
  const rollbackMarkerPath = `${handoffPath}.rolledback`;
  const skippedPath = NodePath.join(userDataDir, "update-skipped.json");

  let state: DesktopUpdateState = initialUpdateState(currentVersion);
  let enabled = false;
  let bundlePath: string | null = null;
  let stagedUpdate: StagedUpdate | null = null;
  let skippedVersion: string | null = null;
  let installStarted = false;
  let disposed = false;
  let logger: UpdateLogger | null = null;
  let inFlightCheck: Promise<DesktopUpdateState> | null = null;
  let activeAbort: AbortController | null = null;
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

  function siblingBundlePaths(appPath: string): {
    readonly stagedAppPath: string;
    readonly backupAppPath: string;
  } {
    const parentDir = NodePath.dirname(appPath);
    return {
      stagedAppPath: NodePath.join(parentDir, ".Maildust-update-staged.app"),
      backupAppPath: NodePath.join(parentDir, ".Maildust-update-previous.app"),
    };
  }

  function reconcilePreviousHandoff(appPath: string): void {
    const { stagedAppPath, backupAppPath } = siblingBundlePaths(appPath);
    const rolledBack = readJsonSafe<UpdateHandoff>(rollbackMarkerPath);
    if (rolledBack !== null && rolledBack.fromVersion === currentVersion) {
      logger?.warn(`Update to v${rolledBack.toVersion} rolled back; skipping that version`);
      skippedVersion = rolledBack.toVersion;
      try {
        writeJsonSynced(skippedPath, { skippedVersion: rolledBack.toVersion });
      } catch {}
      removePathQuietly(rollbackMarkerPath);
      removePathQuietly(handoffPath);
      removePathQuietly(backupAppPath);
      removePathQuietly(stagedAppPath);
    } else {
      const handoff = readJsonSafe<UpdateHandoff>(handoffPath);
      if (handoff !== null) {
        if (handoff.toVersion === currentVersion) {
          logger?.info(`Update to v${currentVersion} confirmed healthy`);
          removePathQuietly(skippedPath);
        } else {
          logger?.info(`Clearing incomplete update handoff for v${handoff.toVersion}`);
        }
        removePathQuietly(handoffPath);
      }
      removePathQuietly(rollbackMarkerPath);
      removePathQuietly(stagedAppPath);
      removePathQuietly(backupAppPath);
    }
    if (skippedVersion === null) {
      const savedSkip = readJsonSafe<{ readonly skippedVersion?: unknown }>(skippedPath);
      if (typeof savedSkip?.skippedVersion === "string") {
        skippedVersion = savedSkip.skippedVersion;
      }
    }
  }

  function launchSwapper(relaunch: boolean): boolean {
    if (!enabled || bundlePath === null || stagedUpdate === null) return false;
    if (
      !NodeFS.existsSync(stagedUpdate.stagedAppPath) ||
      !NodeFS.existsSync(stagedUpdate.swapperPath)
    ) {
      logger?.error("Staged update is no longer on disk");
      stagedUpdate = null;
      return false;
    }
    const diskVersion = readBundleVersionSync(bundlePath);
    if (
      diskVersion !== null &&
      diskVersion !== currentVersion &&
      !isVersionNewer(stagedUpdate.version, diskVersion)
    ) {
      logger?.info(
        `Installed bundle was already updated externally to v${diskVersion}; skipping staged v${stagedUpdate.version}`,
      );
      removePathQuietly(stagedUpdate.stagedAppPath);
      stagedUpdate = null;
      return false;
    }
    const { backupAppPath } = siblingBundlePaths(bundlePath);
    const handoff: UpdateHandoff = {
      fromVersion: currentVersion,
      toVersion: stagedUpdate.version,
      targetPath: bundlePath,
      backupPath: backupAppPath,
      startedAt: new Date().toISOString(),
    };
    writeJsonSynced(handoffPath, handoff);
    logger?.info(
      `Launching atomic swapper for v${stagedUpdate.version} (relaunch=${relaunch ? "1" : "0"})`,
    );
    const child = NodeChildProcess.spawn(
      stagedUpdate.swapperPath,
      [
        "__apply-update",
        "--pid",
        String(process.pid),
        "--target",
        bundlePath,
        "--staged",
        stagedUpdate.stagedAppPath,
        "--backup",
        backupAppPath,
        "--handoff",
        handoffPath,
        "--relaunch",
        relaunch ? "1" : "0",
      ],
      { detached: true, stdio: "ignore" },
    );
    child.unref();
    return true;
  }

  async function stageUpdateFromFeed(
    feed: UpdateFeed,
    appPath: string,
    signal: AbortSignal,
  ): Promise<StagedUpdate> {
    const { stagedAppPath } = siblingBundlePaths(appPath);
    const packPath = NodePath.join(cacheDir, `Maildust-${feed.version}-arm64.pack.zst`);
    const zipPath = NodePath.join(cacheDir, `Maildust-${feed.version}-arm64.zip`);
    await NodeFSPromises.mkdir(cacheDir, { recursive: true });

    const runningElectron = process.versions.electron;
    const canTryPack =
      typeof runningElectron === "string" && runningElectron === feed.electronVersion;
    let usedPack = false;
    if (canTryPack) {
      try {
        const packUrl = resolveReleaseAssetUrl(feed.version, feed.pack.url);
        logger?.info(
          `Downloading update pack v${feed.version} (${(feed.pack.size / 1_000_000).toFixed(2)} MB)`,
        );
        await downloadFileResilient({
          url: packUrl,
          destinationPath: packPath,
          expectedSha256: feed.pack.sha256,
          expectedSize: feed.pack.size,
          fetchFn: electronFetch,
          onProgress: (percent) => {
            if (!disposed) setState(onDownloadProgress(state, percent));
          },
          signal,
        });
        const packBuffer = await NodeFSPromises.readFile(packPath);
        const applied = await applyUpdatePack({
          packBuffer,
          installedAppPath: appPath,
          stagedAppPath,
        });
        if (!applied.ok) {
          logger?.info(`Update pack incompatible (${applied.reason}); falling back to full zip`);
        } else {
          logger?.info(
            `Applied update pack v${applied.version} (reused=${applied.reusedFiles}, patched=${applied.patchedFiles}, shipped=${applied.shippedFiles})`,
          );
          await verifyStagedBundle(stagedAppPath, feed.version, currentVersion);
          usedPack = true;
        }
      } catch (error: unknown) {
        if (signal.aborted || disposed) throw error;
        await NodeFSPromises.rm(stagedAppPath, { recursive: true, force: true });
        const reason = error instanceof Error ? error.message : String(error);
        logger?.warn(`Update pack failed (${reason}); falling back to full zip`);
      } finally {
        await NodeFSPromises.rm(packPath, { force: true });
      }
    } else {
      logger?.info(
        `Electron changed (${runningElectron ?? "unknown"} -> ${feed.electronVersion}); downloading full archive`,
      );
    }

    if (!usedPack) {
      const zipUrl = resolveReleaseAssetUrl(feed.version, feed.zip.url);
      logger?.info(
        `Downloading full archive v${feed.version} (${(feed.zip.size / 1_000_000).toFixed(2)} MB)`,
      );
      if (!disposed) setState(onUpdateAvailable(state, feed.version));
      try {
        await downloadFileResilient({
          url: zipUrl,
          destinationPath: zipPath,
          expectedSha256: feed.zip.sha256,
          expectedSize: feed.zip.size,
          fetchFn: electronFetch,
          onProgress: (percent) => {
            if (!disposed) setState(onDownloadProgress(state, percent));
          },
          signal,
        });
        await extractZipToStage(zipPath, stagedAppPath);
        await verifyStagedBundle(stagedAppPath, feed.version, currentVersion);
      } catch (error: unknown) {
        await NodeFSPromises.rm(stagedAppPath, { recursive: true, force: true });
        throw error;
      } finally {
        await NodeFSPromises.rm(zipPath, { force: true });
      }
    }

    const swapperPath = NodePath.join(stagedAppPath, "Contents", "Resources", "cli", "maildust");
    return { version: feed.version, stagedAppPath, swapperPath };
  }

  async function runCheck(): Promise<DesktopUpdateState> {
    if (!enabled || disposed || bundlePath === null) return state;
    if (
      state.status === "downloaded" ||
      state.status === "downloading" ||
      state.status === "available"
    ) {
      return state;
    }
    if (inFlightCheck !== null) return inFlightCheck;

    const appPath = bundlePath;
    setState(onCheckStarted(state));
    const controller = new AbortController();
    activeAbort = controller;

    const check = (async () => {
      try {
        const feed = await fetchUpdateFeed(controller.signal);
        if (disposed) return state;
        if (!isVersionNewer(feed.version, currentVersion)) {
          logger?.info(`No update available (current v${currentVersion}, latest v${feed.version})`);
          return setState(onUpdateNotAvailable(state));
        }
        if (skippedVersion !== null && feed.version === skippedVersion) {
          logger?.warn(`Skipping v${feed.version} after previous rollback`);
          return setState(onUpdateNotAvailable(state));
        }
        logger?.info(`Update available: v${feed.version}`);
        setState(onUpdateAvailable(state, feed.version));
        const staged = await stageUpdateFromFeed(feed, appPath, controller.signal);
        if (disposed) return state;
        stagedUpdate = staged;
        logger?.info(`Update v${staged.version} verified and ready`);
        return setState(onUpdateDownloaded(state, staged.version));
      } catch (error: unknown) {
        if (disposed) return state;
        console.error("[updates]", error);
        logger?.error(error);
        return setState(onUpdateError(state, shortErrorMessage(error)));
      } finally {
        if (activeAbort === controller) activeAbort = null;
        inFlightCheck = null;
      }
    })();

    inFlightCheck = check;
    return check;
  }

  const onBeforeQuit = () => {
    if (!enabled || installStarted || state.status !== "downloaded" || stagedUpdate === null) {
      return;
    }
    installStarted = true;
    try {
      launchSwapper(false);
    } catch (error: unknown) {
      installStarted = false;
      console.error("[updates] install on quit failed:", error);
      logger?.error(error);
    }
  };

  const initPromise = resolveUpdateTarget().then((target) => {
    if (disposed) return state;
    if (!target.enabled) {
      return setState(initialUpdateState(currentVersion, target.reason));
    }
    enabled = true;
    bundlePath = target.bundlePath;
    logger = createUpdateFileLogger(NodePath.join(Electron.app.getPath("logs"), "updates.log"));
    logger.info(`Updater enabled for v${currentVersion} (${bundlePath})`);
    reconcilePreviousHandoff(bundlePath);
    removePathQuietly(NodePath.join(NodeOS.homedir(), "Library", "Caches", "maildust-updater"));

    Electron.app.on("before-quit", onBeforeQuit);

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
    if (!enabled || state.status !== "downloaded" || installStarted) {
      return false;
    }
    if (stagedUpdate === null) {
      setState(onUpdateError(state, "Staged update is no longer available."));
      return false;
    }
    installStarted = true;
    try {
      const launched = launchSwapper(true);
      if (!launched) {
        installStarted = false;
        setState(onUpdateError(state, "Staged update could not be launched."));
        return false;
      }
      Electron.app.quit();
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
    activeAbort?.abort();
    activeAbort = null;
    clearTimeout(startupTimer);
    clearInterval(pollTimer);
    startupTimer = undefined;
    pollTimer = undefined;
    if (enabled) {
      Electron.app.removeListener("before-quit", onBeforeQuit);
      logger = null;
    }
    Electron.ipcMain.removeHandler(GET_APP_UPDATE_STATE_CHANNEL);
    Electron.ipcMain.removeHandler(CHECK_FOR_APP_UPDATES_CHANNEL);
    Electron.ipcMain.removeHandler(INSTALL_APP_UPDATE_CHANNEL);
  };
}
