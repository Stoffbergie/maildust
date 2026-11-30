// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolves the bundled server and web build next to the app.
import * as NodePath from "node:path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  DesktopAttachmentMode,
  DesktopServerConnection,
  DesktopSettingsPane,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import * as Electron from "electron";

import * as DesktopBackend from "./backend/DesktopBackend.ts";
import { APP_URL, handleAppProtocol, registerAppSchemePrivileges } from "./electron/appProtocol.ts";
import { clearAttachmentFolder, openAttachment } from "./electron/attachments.ts";
import { openExternalUrl, parseExternalUrl } from "./electron/externalLinks.ts";
import {
  GET_SERVER_CONNECTION_CHANNEL,
  OPEN_ATTACHMENT_CHANNEL,
  OPEN_EXTERNAL_CHANNEL,
  OPEN_SYSTEM_SETTINGS_CHANNEL,
  RELAUNCH_CHANNEL,
} from "./ipc/channels.ts";
import { handleUnsubscribePages } from "./unsubscribe/unsubscribePages.ts";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim() || undefined;
const appUrl = new URL(devServerUrl ?? APP_URL);

/** Matches `--toolbar-height` in the web app, so the traffic lights sit in its toolbar row. */
const TOOLBAR_HEIGHT = 52;
const TRAFFIC_LIGHT_RADIUS = 7;

const SETTINGS_URLS: Record<DesktopSettingsPane, string> = {
  fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
};

/** Permissions the app itself uses. Everything else a page could ask for is refused. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write"]);

function resourcePath(...segments: ReadonlyArray<string>): string {
  if (Electron.app.isPackaged) return NodePath.join(process.resourcesPath, ...segments);
  return NodePath.join(__dirname, "../..", ...segments);
}

const serverEntryPath = Electron.app.isPackaged
  ? resourcePath("server", "bin.mjs")
  : resourcePath("server", "dist", "bin.mjs");
const webDirectory = Electron.app.isPackaged ? resourcePath("web") : resourcePath("web", "dist");

registerAppSchemePrivileges();

/**
 * Whether a URL belongs to the app. Protocol and host are compared directly: Node gives a
 * `mailbridge:` URL the opaque origin `"null"`, which every other opaque URL shares.
 */
function isAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === appUrl.protocol && parsed.host === appUrl.host;
  } catch {
    return false;
  }
}

/** A message frame is a `srcdoc` document; it may never navigate anywhere else. */
function isMessageFrameUrl(url: string): boolean {
  return url === "about:srcdoc" || url === "about:blank";
}

function isPane(value: unknown): value is DesktopSettingsPane {
  return value === "fullDiskAccess" || value === "automation";
}

function isAttachmentMode(value: unknown): value is DesktopAttachmentMode {
  return value === "open" || value === "quickLook";
}

function isAttachmentFile(value: unknown): value is { fileName: string; data: Uint8Array } {
  if (typeof value !== "object" || value === null) return false;
  return (
    "fileName" in value &&
    typeof value.fileName === "string" &&
    "data" in value &&
    value.data instanceof Uint8Array
  );
}

/**
 * Keeps every page inside the app: links from mail open in the default browser, nothing may open
 * a window, navigate the app away, attach a webview or ask for a permission it does not need.
 */
function lockDown(window: Electron.BrowserWindow) {
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (parseExternalUrl(url) !== null) void openExternalUrl(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (parseExternalUrl(url) !== null) void openExternalUrl(url);
  });
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    if (isMessageFrameUrl(event.url)) return;
    event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(ALLOWED_PERMISSIONS.has(permission)),
  );
  contents.session.setPermissionCheckHandler((_contents, permission) =>
    ALLOWED_PERMISSIONS.has(permission),
  );
}

/** Privileged calls come only from the app's own page in its main frame, never a message frame. */
function fromAppWindow(
  window: Electron.BrowserWindow,
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
) {
  const frame = event.senderFrame;
  return (
    event.sender === window.webContents &&
    frame !== null &&
    frame === window.webContents.mainFrame &&
    isAppUrl(frame.url)
  );
}

function handleBridge(window: Electron.BrowserWindow, connection: DesktopServerConnection) {
  Electron.ipcMain.on(GET_SERVER_CONNECTION_CHANNEL, (event) => {
    event.returnValue = fromAppWindow(window, event) ? connection : null;
  });
  Electron.ipcMain.handle(OPEN_EXTERNAL_CHANNEL, (event, url: unknown) => {
    if (!fromAppWindow(window, event) || typeof url !== "string") return false;
    return openExternalUrl(url);
  });
  Electron.ipcMain.handle(OPEN_ATTACHMENT_CHANNEL, (event, file: unknown, mode: unknown) => {
    if (!fromAppWindow(window, event) || !isAttachmentFile(file) || !isAttachmentMode(mode)) {
      return false;
    }
    return openAttachment(window, file, mode);
  });
  Electron.ipcMain.handle(OPEN_SYSTEM_SETTINGS_CHANNEL, async (event, pane: unknown) => {
    if (!fromAppWindow(window, event) || !isPane(pane)) return false;
    await Electron.shell.openExternal(SETTINGS_URLS[pane]);
    return true;
  });
  Electron.ipcMain.on(RELAUNCH_CHANNEL, (event) => {
    if (!fromAppWindow(window, event)) return;
    Electron.app.relaunch();
    Electron.app.quit();
  });
  handleUnsubscribePages((event) => fromAppWindow(window, event));
}

const createWindow = Effect.fn("desktop.createWindow")(function* (
  connection: DesktopServerConnection,
) {
  const dark = Electron.nativeTheme.shouldUseDarkColors;
  const window = new Electron.BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 880,
    minHeight: 520,
    show: false,
    title: "Mailbridge",
    backgroundColor: dark ? "#1b1b1d" : "#ffffff",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: TOOLBAR_HEIGHT / 2 - TRAFFIC_LIGHT_RADIUS },
    webPreferences: {
      preload: NodePath.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: true,
    },
  });
  lockDown(window);
  handleBridge(window, connection);
  window.once("ready-to-show", () => window.show());
  yield* Effect.promise(() => window.loadURL(appUrl.toString()));
});

const untilAllWindowsClosed = Effect.callback<void>((resume) => {
  Electron.app.once("window-all-closed", () => resume(Effect.void));
});

const program = Effect.gen(function* () {
  yield* Effect.promise(() => Electron.app.whenReady());
  yield* Effect.promise(clearAttachmentFolder);
  const backend = yield* DesktopBackend.DesktopBackend;
  if (devServerUrl === undefined) handleAppProtocol(webDirectory);
  yield* createWindow(backend.connection);
  yield* untilAllWindowsClosed;
});

const layerBackend = DesktopBackend.layer({
  executablePath: process.execPath,
  serverEntryPath,
}).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)));

program.pipe(
  Effect.provide(layerBackend),
  Effect.ensuring(Effect.sync(() => Electron.app.quit())),
  NodeRuntime.runMain,
);
