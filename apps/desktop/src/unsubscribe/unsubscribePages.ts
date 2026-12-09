// @effect-diagnostics globalTimers:off -- Page events arrive as Electron callbacks and timers bound how long a page runs or is kept.
// @effect-diagnostics nodeBuiltinImport:off -- Each page session gets an unguessable partition name.
import * as NodeCrypto from "node:crypto";

import type { DesktopUnsubscribePageRequest, UnsubscribePageResult } from "@maildust/contracts";
import { isPublicWebUrl } from "@maildust/shared/publicAddress";
import * as Electron from "electron";

import {
  CLOSE_UNSUBSCRIBE_PAGE_CHANNEL,
  RUN_UNSUBSCRIBE_PAGE_CHANNEL,
  SHOW_UNSUBSCRIBE_PAGE_CHANNEL,
} from "./channels.ts";
import { runUnsubscribePage, type PageLoadResult, type UnsubscribePageHost } from "./pageDriver.ts";

/** How long a page that needs the user stays loaded, ready to show. */
const KEEP_PAGE_MILLIS = 10 * 60 * 1000;
/** The agent runs in its own JavaScript world, out of reach of the page's scripts. */
const AGENT_WORLD_ID = 1031;
const QUIET_AFTER_ACTION_MILLIS = 1_200;
const ADDRESS_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+$/;
const ABORTED_LOAD = -3;
const NETWORK_PROTOCOLS = ["https:", "http:", "wss:", "ws:"];

interface KeptPage {
  readonly window: Electron.BrowserWindow;
  readonly timer: ReturnType<typeof setTimeout>;
}

const keptPages = new Map<string, KeptPage>();
let activeRuns = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Whether any background unsubscribe page is currently running or kept open for the user. */
export function hasActiveUnsubscribePages(): boolean {
  return activeRuns > 0 || keptPages.size > 0;
}

function isWebUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The host a request goes to over the network, or null for one that stays in the page. */
function hostOfNetworkUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return NETWORK_PROTOCOLS.includes(parsed.protocol) ? parsed.host : null;
  } catch {
    return null;
  }
}

function isRequest(value: unknown): value is DesktopUnsubscribePageRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { url?: unknown; address?: unknown };
  return (
    typeof candidate.url === "string" &&
    isWebUrl(candidate.url) &&
    typeof candidate.address === "string" &&
    ADDRESS_PATTERN.test(candidate.address)
  );
}

/**
 * A window that is never shown unless the user asks, in a throwaway in-memory session that shares
 * nothing with the app: no preload, no Node, no permissions, no downloads, no pop-ups, no dialogs,
 * navigation only to web pages, and no request of any kind to this Mac or the local network.
 */
function makePageWindow(): Electron.BrowserWindow {
  const pageSession = Electron.session.fromPartition(`unsubscribe-${NodeCrypto.randomUUID()}`, {
    cache: false,
  });
  pageSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  pageSession.setPermissionCheckHandler(() => false);
  pageSession.setDevicePermissionHandler(() => false);
  pageSession.on("will-download", (event, item) => {
    event.preventDefault();
    item.cancel();
  });
  const publicHosts = new Map<string, Promise<boolean>>();
  pageSession.webRequest.onBeforeRequest((details, respond) => {
    const host = hostOfNetworkUrl(details.url);
    if (host === null) {
      respond({});
      return;
    }
    const isPublic = publicHosts.get(host) ?? isPublicWebUrl(details.url, NETWORK_PROTOCOLS);
    publicHosts.set(host, isPublic);
    void isPublic.then((allowed) => respond({ cancel: !allowed }));
  });
  const window = new Electron.BrowserWindow({
    show: false,
    width: 960,
    height: 760,
    title: "Unsubscribe",
    paintWhenInitiallyHidden: true,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      session: pageSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      javascript: true,
      backgroundThrottling: false,
      disableDialogs: true,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: false,
      autoplayPolicy: "document-user-activation-required",
    },
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => {
    if (!isWebUrl(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (!isWebUrl(event.url)) event.preventDefault();
  });
  contents.on("will-frame-navigate", (event) => {
    if (!isWebUrl(event.url) && event.url !== "about:blank") event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("login", (event) => event.preventDefault());
  contents.on("select-client-certificate", (event) => event.preventDefault());
  return window;
}

function hostFor(window: Electron.BrowserWindow): UnsubscribePageHost {
  const contents = window.webContents;
  let navigationsStarted = 0;
  let documentsReady = 0;
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) navigationsStarted += 1;
  });
  contents.on("dom-ready", () => {
    documentsReady = navigationsStarted;
  });

  const waitForDocument = (timeoutMillis: number) =>
    new Promise<PageLoadResult>((resolve) => {
      const finish = (result: PageLoadResult) => {
        clearTimeout(timer);
        contents.off("dom-ready", onReady);
        contents.off("did-fail-load", onFail);
        resolve(result);
      };
      const onReady = () => finish("ready");
      const onFail = (
        _event: Electron.Event,
        errorCode: number,
        _description: string,
        _url: string,
        isMainFrame: boolean,
      ) => {
        if (isMainFrame && errorCode !== ABORTED_LOAD) finish("failed");
      };
      const timer = setTimeout(() => finish("timedOut"), timeoutMillis);
      contents.on("dom-ready", onReady);
      contents.on("did-fail-load", onFail);
    });

  return {
    load: (url, timeoutMillis) => {
      const ready = waitForDocument(timeoutMillis);
      contents.loadURL(url).catch(() => undefined);
      return ready;
    },
    evaluate: (source) =>
      contents.executeJavaScriptInIsolatedWorld(AGENT_WORLD_ID, [{ code: source }], false),
    settle: async (timeoutMillis) => {
      const startedBefore = navigationsStarted;
      const quiet = Math.min(QUIET_AFTER_ACTION_MILLIS, timeoutMillis);
      await new Promise((resolve) => setTimeout(resolve, quiet));
      if (navigationsStarted === startedBefore) return false;
      if (navigationsStarted > documentsReady) {
        return (await waitForDocument(Math.max(0, timeoutMillis - quiet))) === "ready";
      }
      return true;
    },
  };
}

function closeKept(pageId: string) {
  const kept = keptPages.get(pageId);
  if (kept === undefined) return;
  keptPages.delete(pageId);
  clearTimeout(kept.timer);
  if (!kept.window.isDestroyed()) kept.window.destroy();
}

function keep(window: Electron.BrowserWindow): string {
  const pageId = NodeCrypto.randomUUID();
  const timer = setTimeout(() => closeKept(pageId), KEEP_PAGE_MILLIS);
  keptPages.set(pageId, { window, timer });
  window.on("closed", () => {
    const kept = keptPages.get(pageId);
    if (kept === undefined) return;
    clearTimeout(kept.timer);
    keptPages.delete(pageId);
  });
  return pageId;
}

async function runInWindow(request: DesktopUnsubscribePageRequest): Promise<UnsubscribePageResult> {
  activeRuns += 1;
  const window = makePageWindow();
  try {
    const outcome = await runUnsubscribePage(hostFor(window), request);
    if (outcome._tag === "needsYou") {
      return { _tag: "needsYou", reason: outcome.reason, pageId: keep(window) };
    }
    window.destroy();
    return outcome;
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return { _tag: "failed", reason: "pageFailed" };
  } finally {
    activeRuns -= 1;
  }
}

/** Runs one page at a time, so a burst of unsubscribes never opens a crowd of pages. */
function runQueued(request: DesktopUnsubscribePageRequest): Promise<UnsubscribePageResult> {
  const run = queue.then(() => runInWindow(request));
  queue = run.catch(() => undefined);
  return run;
}

function showKept(pageId: string): boolean {
  const kept = keptPages.get(pageId);
  if (kept === undefined || kept.window.isDestroyed()) return false;
  clearTimeout(kept.timer);
  kept.window.setFocusable(true);
  kept.window.setSkipTaskbar(false);
  kept.window.show();
  return true;
}

/**
 * Answers the unsubscribe page calls from the preload. `isFromApp` decides whether a call came
 * from the app's own page, the same check every other privileged call makes.
 */
export function handleUnsubscribePages(
  isFromApp: (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => boolean,
): void {
  Electron.ipcMain.handle(RUN_UNSUBSCRIBE_PAGE_CHANNEL, (event, request: unknown) => {
    if (!isFromApp(event) || !isRequest(request)) {
      const refused: UnsubscribePageResult = { _tag: "failed", reason: "pageFailed" };
      return refused;
    }
    return runQueued({ url: request.url, address: request.address });
  });
  Electron.ipcMain.handle(SHOW_UNSUBSCRIBE_PAGE_CHANNEL, (event, pageId: unknown) => {
    if (!isFromApp(event) || typeof pageId !== "string") return false;
    return showKept(pageId);
  });
  Electron.ipcMain.on(CLOSE_UNSUBSCRIBE_PAGE_CHANNEL, (event, pageId: unknown) => {
    if (!isFromApp(event) || typeof pageId !== "string") return;
    closeKept(pageId);
  });
}
