import * as Electron from "electron";

import { openExternalUrl, parseExternalUrl } from "./externalLinks.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";
import { restoreWindowState, trackWindowState } from "./windowState.ts";

/**
 * Everything on the window's top line is centred this far from the top, the window buttons
 * included. macOS draws each button as a 14 pt circle filling its frame, and the position Electron
 * takes is the frame's top-left corner.
 */
const TOP_LINE_CENTER = 34;
const WINDOW_BUTTON_SIZE = 14;
const WINDOW_BUTTONS_LEFT = 18;
const DEFAULT_SIZE = { width: 1280, height: 820 };
const MINIMUM_SIZE = { width: 880, height: 520 };

/** Permissions the app itself uses. Everything else a page could ask for is refused. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write"]);

export interface MainWindowOptions {
  readonly appUrl: URL;
  readonly preloadPath: string;
  /** Handles a link the app opens itself, such as a mail link clicked in a message. */
  readonly routeAppLink: (url: string) => boolean;
}

let options: MainWindowOptions | null = null;
let current: Electron.BrowserWindow | null = null;
let maximizeWhenShown = false;
const createdListeners: Array<(window: Electron.BrowserWindow) => void> = [];

/**
 * Whether a URL belongs to the app. Protocol and host are compared directly: Node gives a
 * `mailbridge:` URL the opaque origin `"null"`, which every other opaque URL shares.
 */
function isAppUrl(url: string): boolean {
  if (options === null) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === options.appUrl.protocol && parsed.host === options.appUrl.host;
  } catch {
    return false;
  }
}

/** A message frame is a `srcdoc` document; it may never navigate anywhere else. */
function isMessageFrameUrl(url: string): boolean {
  return url === "about:srcdoc" || url === "about:blank";
}

function openOutside(url: string, routeAppLink: (url: string) => boolean): void {
  if (routeAppLink(url)) return;
  if (parseExternalUrl(url) !== null) void openExternalUrl(url);
}

/**
 * Keeps every page inside the app: mail and message links open in the app, web links in the
 * default browser, and nothing may open a window, navigate the app away, attach a webview or ask
 * for a permission it does not need.
 */
function lockDown(window: Electron.BrowserWindow, routeAppLink: (url: string) => boolean) {
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url, routeAppLink);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openOutside(url, routeAppLink);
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

export function getMainWindow(): Electron.BrowserWindow | null {
  if (current === null || current.isDestroyed()) return null;
  return current;
}

/** Privileged calls come only from the app's own page in its main frame, never a message frame. */
export function isFromAppMainFrame(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  const window = getMainWindow();
  if (window === null) return false;
  const frame = event.senderFrame;
  return (
    event.sender === window.webContents &&
    frame !== null &&
    frame === window.webContents.mainFrame &&
    isAppUrl(frame.url)
  );
}

/** Runs for each main window the app creates, including one made again after it was closed. */
export function onMainWindowCreated(listener: (window: Electron.BrowserWindow) => void): void {
  createdListeners.push(listener);
}

function reveal(window: Electron.BrowserWindow): void {
  if (isHiddenVerification) return;
  if (maximizeWhenShown) {
    maximizeWhenShown = false;
    window.maximize();
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function createMainWindow(windowOptions: MainWindowOptions, show: boolean): Electron.BrowserWindow {
  const dark = Electron.nativeTheme.shouldUseDarkColors;
  const restored = restoreWindowState(MINIMUM_SIZE);
  const window = new Electron.BrowserWindow({
    ...(restored.bounds ?? DEFAULT_SIZE),
    minWidth: MINIMUM_SIZE.width,
    minHeight: MINIMUM_SIZE.height,
    show: false,
    title: "Mailbridge",
    backgroundColor: dark ? "#1b1b1d" : "#ffffff",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: WINDOW_BUTTONS_LEFT, y: TOP_LINE_CENTER - WINDOW_BUTTON_SIZE / 2 },
    webPreferences: {
      preload: windowOptions.preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: true,
    },
  });
  current = window;
  maximizeWhenShown = restored.isMaximized;
  lockDown(window, windowOptions.routeAppLink);
  trackWindowState(window);
  window.on("closed", () => {
    if (current === window) current = null;
  });
  if (show) window.once("ready-to-show", () => reveal(window));
  for (const listener of createdListeners) listener(window);
  void window.loadURL(windowOptions.appUrl.toString()).catch(() => undefined);
  return window;
}

/** Creates the first window. A quiet start, such as at login, loads it without showing it. */
export function openMainWindow(windowOptions: MainWindowOptions, show: boolean): void {
  options = windowOptions;
  createMainWindow(windowOptions, show);
}

/** Brings the window forward, making it again when it was closed. Does nothing before it exists. */
export function presentMainWindow(): void {
  if (options === null) return;
  const window = getMainWindow();
  if (window === null) {
    createMainWindow(options, true);
    return;
  }
  reveal(window);
}
