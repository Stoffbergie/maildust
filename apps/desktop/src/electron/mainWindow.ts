import type { DesktopWindowActivity } from "@maildust/contracts";
import * as Electron from "electron";

import { WINDOW_ACTIVITY_CHANNEL } from "../ipc/channels.ts";
import { openExternalUrl, parseExternalUrl } from "./externalLinks.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";
import { themeWindowColor } from "./themePaint.ts";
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
const BACKGROUND_PRESSURE_DELAY_MILLIS = 60_000;
const HIDDEN_TEARDOWN_DELAY_MILLIS = 5 * 60_000;

/** Permissions the app itself uses. Everything else a page could ask for is refused. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write"]);

export interface MainWindowOptions {
  readonly appUrl: URL;
  readonly preloadPath: string;
  /** Handles a link the app opens itself, such as a mail link clicked in a message. */
  readonly routeAppLink: (url: string) => boolean;
  /** Runs once just before the first window is created, so quiet starts avoid spawning a spare renderer. */
  readonly prepareSession: () => void;
  /** Extra main-process guard checked before releasing a hidden window (for example active unsubscribe pages). */
  readonly canTearDownWhenHidden: () => boolean;
  /** Called once right after an idle hidden window tears down, for event-driven background maintenance. */
  readonly onHiddenTeardown?: () => void;
  /** Called whenever active compose, pending actions, or prompts change in the renderer. */
  readonly onTransientWorkChange?: (busy: boolean) => void;
}

let options: MainWindowOptions | null = null;
let current: Electron.BrowserWindow | null = null;
let maximizeWhenShown = false;
let sessionPrepared = false;
let rendererKeepAlive = false;
let reopenOnBecomeActive = false;
const createdListeners: Array<(window: Electron.BrowserWindow) => void> = [];

/**
 * Whether a URL belongs to the app. Protocol and host are compared directly: Node gives a
 * `maildust:` URL the opaque origin `"null"`, which every other opaque URL shares.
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

async function triggerBackgroundMemoryPressure(contents: Electron.WebContents): Promise<void> {
  if (contents.isDestroyed() || contents.debugger.isAttached()) return;
  try {
    contents.debugger.attach("1.3");
    await contents.debugger.sendCommand("Memory.simulatePressureNotification", {
      level: "critical",
    });
  } catch {
    return;
  } finally {
    if (!contents.isDestroyed() && contents.debugger.isAttached()) {
      contents.debugger.detach();
    }
  }
}

function trackWindowActivity(
  window: Electron.BrowserWindow,
  windowOptions: MainWindowOptions,
): void {
  let pressureTimer: ReturnType<typeof setTimeout> | undefined;
  let teardownTimer: ReturnType<typeof setTimeout> | undefined;
  let hasLoaded = false;
  const currentActivity = (): DesktopWindowActivity => ({
    focused: window.isFocused(),
    hidden: !window.isVisible() || window.isMinimized(),
    fullScreen: window.isFullScreen(),
  });
  const cancelPressure = () => {
    if (pressureTimer === undefined) return;
    clearTimeout(pressureTimer);
    pressureTimer = undefined;
  };
  const cancelTeardown = () => {
    if (teardownTimer === undefined) return;
    clearTimeout(teardownTimer);
    teardownTimer = undefined;
  };
  const isHiddenForTeardown = () =>
    !isHiddenVerification &&
    !window.isDestroyed() &&
    hasLoaded &&
    !window.isVisible() &&
    !window.isMinimized() &&
    !window.isFullScreen();
  const scheduleTeardown = () => {
    if (teardownTimer !== undefined) return;
    // @effect-diagnostics-next-line globalTimers:off -- Runs on Electron window events outside an Effect runtime.
    teardownTimer = setTimeout(() => {
      teardownTimer = undefined;
      if (!isHiddenForTeardown()) return;
      if (hasActiveTransientWork()) {
        scheduleTeardown();
        return;
      }
      reopenOnBecomeActive = true;
      window.close();
      windowOptions.onHiddenTeardown?.();
    }, HIDDEN_TEARDOWN_DELAY_MILLIS);
  };
  const syncTeardown = () => {
    if (isHiddenForTeardown()) scheduleTeardown();
    else cancelTeardown();
  };
  const schedulePressure = () => {
    cancelPressure();
    // @effect-diagnostics-next-line globalTimers:off -- Runs on Electron window events outside an Effect runtime.
    pressureTimer = setTimeout(() => {
      pressureTimer = undefined;
      if (window.isDestroyed()) return;
      const activity = currentActivity();
      if (!activity.focused || activity.hidden) {
        void triggerBackgroundMemoryPressure(window.webContents);
      }
    }, BACKGROUND_PRESSURE_DELAY_MILLIS);
  };
  const emit = () => {
    if (window.isDestroyed()) return;
    const activity = currentActivity();
    if (!activity.focused || activity.hidden) schedulePressure();
    else cancelPressure();
    syncTeardown();
    if (!window.webContents.isDestroyed()) {
      window.webContents.send(WINDOW_ACTIVITY_CHANNEL, activity);
    }
  };
  window.on("focus", emit);
  window.on("blur", emit);
  window.on("show", emit);
  window.on("hide", emit);
  window.on("minimize", emit);
  window.on("restore", emit);
  window.on("enter-full-screen", emit);
  window.on("leave-full-screen", emit);
  window.webContents.on("did-finish-load", () => {
    hasLoaded = true;
    emit();
  });
  window.on("closed", () => {
    cancelPressure();
    cancelTeardown();
    rendererKeepAlive = false;
    windowOptions.onTransientWorkChange?.(false);
  });
}

function createMainWindow(windowOptions: MainWindowOptions, show: boolean): Electron.BrowserWindow {
  if (!sessionPrepared) {
    sessionPrepared = true;
    windowOptions.prepareSession();
  }
  const restored = restoreWindowState(MINIMUM_SIZE);
  const window = new Electron.BrowserWindow({
    ...(restored.bounds ?? DEFAULT_SIZE),
    minWidth: MINIMUM_SIZE.width,
    minHeight: MINIMUM_SIZE.height,
    show: false,
    title: "Maildust",
    backgroundColor: themeWindowColor(),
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
  trackWindowActivity(window, windowOptions);
  window.on("closed", () => {
    if (current === window) current = null;
  });
  if (show) window.once("ready-to-show", () => reveal(window));
  for (const listener of createdListeners) listener(window);
  void window.loadURL(windowOptions.appUrl.toString()).catch(() => undefined);
  return window;
}

/** Updates whether transient UI work in the renderer prevents tearing down a hidden window. */
export function setMainWindowKeepAlive(keepAlive: boolean): void {
  if (rendererKeepAlive === keepAlive) return;
  rendererKeepAlive = keepAlive;
  options?.onTransientWorkChange?.(keepAlive);
}

/** Whether active compose, sends, prompts, DevTools, or unsubscribe pages forbid background maintenance. */
export function hasActiveTransientWork(): boolean {
  if (rendererKeepAlive) return true;
  const window = getMainWindow();
  if (window !== null && window.webContents.isDevToolsOpened()) return true;
  if (options !== null && !options.canTearDownWhenHidden()) return true;
  return false;
}

/** Reopens the main window on Cmd+Tab after an automatic hidden-window teardown. */
export function reopenMainWindowIfTornDown(): void {
  if (!reopenOnBecomeActive || getMainWindow() !== null) return;
  presentMainWindow();
}

/**
 * Saves the window options and creates the first window when `show` is true. A quiet start, such
 * as at login or `--background` for local agents, defers window creation until the app is opened.
 */
export function openMainWindow(windowOptions: MainWindowOptions, show: boolean): void {
  options = windowOptions;
  if (show) createMainWindow(windowOptions, true);
}

/** Brings the window forward, making it again when it was closed. Does nothing before it exists. */
export function presentMainWindow(): void {
  reopenOnBecomeActive = false;
  if (options === null) return;
  const window = getMainWindow();
  if (window === null) {
    createMainWindow(options, true);
    return;
  }
  reveal(window);
}
