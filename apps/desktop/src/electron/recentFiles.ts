// @effect-diagnostics nodeBuiltinImport:off -- Looks through the user's screenshot and Downloads folders.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { DesktopLocalFileResult } from "@mailbridge/contracts";
import * as Electron from "electron";

import { GET_LATEST_DOWNLOAD_CHANNEL, GET_LATEST_SCREENSHOT_CHANNEL } from "../ipc/channels.ts";
import { readLocalFile } from "./localFiles.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

/** macOS marks every screenshot it saves with this attribute, whatever the file is called. */
const SCREENSHOT_ATTRIBUTE = "com.apple.metadata:kMDItemIsScreenCapture";
const SCREENSHOT_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".heic",
  ".tif",
  ".tiff",
  ".gif",
  ".pdf",
]);
const MAX_SCREENSHOT_CANDIDATES = 25;
const UNFINISHED_DOWNLOAD_EXTENSIONS = new Set([
  ".crdownload",
  ".download",
  ".part",
  ".partial",
  ".opdownload",
]);
const COMMAND_TIMEOUT_MILLIS = 2_000;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

interface FolderEntry {
  readonly path: string;
  readonly createdAt: number;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await NodeFS.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function expandHome(path: string): string {
  if (path === "~") return NodeOS.homedir();
  if (path.startsWith("~/")) return NodePath.join(NodeOS.homedir(), path.slice(2));
  return path;
}

/** Where screenshots go: the folder set in the Screenshot app, else the Desktop as macOS does. */
async function screenshotFolder(): Promise<string> {
  const desktop = Electron.app.getPath("desktop");
  try {
    const { stdout } = await execFile(
      "/usr/bin/defaults",
      ["read", "com.apple.screencapture", "location"],
      { timeout: COMMAND_TIMEOUT_MILLIS },
    );
    const configured = expandHome(stdout.trim());
    if (configured !== "" && (await isDirectory(configured))) return configured;
    return desktop;
  } catch {
    return desktop;
  }
}

/** Visible regular files in a folder, newest first by when they were created there. */
async function filesNewestFirst(
  folder: string,
  include: (fileName: string) => boolean,
): Promise<Array<FolderEntry>> {
  let names: Array<string>;
  try {
    names = await NodeFS.readdir(folder);
  } catch {
    return [];
  }
  const visible = names.filter((name) => !name.startsWith(".") && include(name));
  const found = await Promise.all(
    visible.map(async (name) => {
      const path = NodePath.join(folder, name);
      try {
        const stats = await NodeFS.stat(path);
        return stats.isFile() ? { path, createdAt: stats.birthtimeMs } : null;
      } catch {
        return null;
      }
    }),
  );
  const entries = found.filter((entry) => entry !== null);
  return entries.sort((left, right) => right.createdAt - left.createdAt);
}

async function isScreenshot(path: string): Promise<boolean> {
  try {
    await execFile("/usr/bin/xattr", ["-p", SCREENSHOT_ATTRIBUTE, path], {
      timeout: COMMAND_TIMEOUT_MILLIS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function findLatestScreenshot(): Promise<string | null> {
  const folder = await screenshotFolder();
  const candidates = await filesNewestFirst(folder, (name) =>
    SCREENSHOT_EXTENSIONS.has(NodePath.extname(name).toLowerCase()),
  );
  for (const candidate of candidates.slice(0, MAX_SCREENSHOT_CANDIDATES)) {
    if (await isScreenshot(candidate.path)) return candidate.path;
  }
  return null;
}

export async function findLatestDownload(): Promise<string | null> {
  const candidates = await filesNewestFirst(
    Electron.app.getPath("downloads"),
    (name) => !UNFINISHED_DOWNLOAD_EXTENSIONS.has(NodePath.extname(name).toLowerCase()),
  );
  return candidates[0]?.path ?? null;
}

async function readFound(path: string | null): Promise<DesktopLocalFileResult> {
  if (path === null) return { _tag: "notFound" };
  return readLocalFile(path);
}

/** Lets compose attach the newest screenshot or download with one key. */
export function handleRecentFiles(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(GET_LATEST_SCREENSHOT_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return null;
    return readFound(await findLatestScreenshot());
  });
  Electron.ipcMain.handle(GET_LATEST_DOWNLOAD_CHANNEL, async (event) => {
    if (!isTrustedSender(event)) return null;
    return readFound(await findLatestDownload());
  });
}
