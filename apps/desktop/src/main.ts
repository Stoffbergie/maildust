import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolves the bundled server and web build next to the app.
import * as NodePath from "node:path";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AttachmentId,
  MAIL_METHODS,
  MessageRef,
  type DesktopAttachmentMode,
  type DesktopServerConnection,
  type DesktopSettingsPane,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";
import * as Electron from "electron";

import * as DesktopBackend from "./backend/DesktopBackend.ts";
import * as DesktopMailClient from "./backend/DesktopMailClient.ts";
import { keepInboxBadge } from "./backend/inboxBadge.ts";
import { startMailIfStopped } from "./backend/startMail.ts";
import {
  APP_URL,
  handleAppProtocol,
  registerAppSchemePrivileges,
  serverOriginOf,
} from "./electron/appProtocol.ts";
import { clearDragFolder, handleAttachmentDrag } from "./electron/attachmentDrag.ts";
import { handleAttachmentSaving } from "./electron/attachmentSaving.ts";
import { clearAttachmentFolder, openAttachment } from "./electron/attachments.ts";
import { openExternalUrl } from "./electron/externalLinks.ts";
import { applyHiddenVerification, isHiddenVerification } from "./electron/hiddenVerification.ts";
import { handleInboundListening } from "./electron/inbound.ts";
import { handleCommandLineTool } from "./electron/commandLineTool.ts";
import { handleLaunchAtLogin, wasOpenedAtLogin } from "./electron/launchAtLogin.ts";
import { handleMailLinkHandler, routeComposeLink } from "./electron/mailLinks.ts";
import {
  getMainWindow,
  hasActiveTransientWork,
  isFromAppMainFrame,
  openMainWindow,
  presentMainWindow,
  reopenMainWindowIfTornDown,
  setMainWindowKeepAlive,
} from "./electron/mainWindow.ts";
import { handleCopyMessageLink, routeMessageLink } from "./electron/messageLinks.ts";
import { handleOpenFiles } from "./electron/openFiles.ts";
import { handlePasteAndMatchStyle } from "./electron/pasteAndMatchStyle.ts";
import { movePreviousAppData } from "./electron/previousAppData.ts";
import { handleRecentFiles } from "./electron/recentFiles.ts";
import { handleTextContextMenu } from "./electron/textContextMenu.ts";
import { followThemeMode } from "./electron/themePaint.ts";
import { handleUiState } from "./electron/uiState.ts";
import {
  GET_SERVER_CONNECTION_CHANNEL,
  OPEN_ATTACHMENT_CHANNEL,
  OPEN_EXTERNAL_CHANNEL,
  OPEN_SYSTEM_SETTINGS_CHANNEL,
  RELAUNCH_CHANNEL,
  REPORT_KEEP_WINDOW_ALIVE_CHANNEL,
} from "./ipc/channels.ts";
import { keepNewMailNotifications } from "./notifications/newMailNotifications.ts";
import { handleNotificationSetup } from "./notifications/notificationSetup.ts";
import {
  handleUnsubscribePages,
  hasActiveUnsubscribePages,
} from "./unsubscribe/unsubscribePages.ts";
import { handleAppUpdates } from "./updates/appUpdates.ts";

applyHiddenVerification();
if (!isHiddenVerification) {
  Electron.app.setPath(
    "userData",
    NodePath.join(NodeOS.homedir(), "Library", "Application Support", Electron.app.getName()),
  );
}
movePreviousAppData();

const isOnlyCopy = Electron.app.requestSingleInstanceLock();
/** The command line tool starts the app this way when an agent needs it: no window, no focus. */
const BACKGROUND_ARGUMENT = "--background";
const startedInBackground = process.argv.includes(BACKGROUND_ARGUMENT);

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim() || undefined;
const appUrl = new URL(devServerUrl ?? APP_URL);

const SETTINGS_URLS: Record<DesktopSettingsPane, string> = {
  fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  mailNotifications:
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.apple.mail",
};

function resourcePath(...segments: ReadonlyArray<string>): string {
  if (Electron.app.isPackaged) return NodePath.join(process.resourcesPath, ...segments);
  return NodePath.join(__dirname, "../..", ...segments);
}

const serverEntryPath = Electron.app.isPackaged
  ? resourcePath("server", "bin.mjs")
  : resourcePath("server", "dist", "bin.mjs");
const webDirectory = Electron.app.isPackaged ? resourcePath("web") : resourcePath("web", "dist");

function isPane(value: unknown): value is DesktopSettingsPane {
  return value === "fullDiskAccess" || value === "automation" || value === "mailNotifications";
}

function isAttachmentMode(value: unknown): value is DesktopAttachmentMode {
  return value === "open" || value === "quickLook";
}

const isAttachmentTarget = Schema.is(
  Schema.Struct({
    message: MessageRef,
    attachmentId: AttachmentId,
    fileName: Schema.optionalKey(Schema.String),
  }),
);

/** Mail links and message links, whether macOS opened them or they were clicked inside the app. */
function routeAppLink(url: string): boolean {
  return routeComposeLink(url) || routeMessageLink(url);
}

function handleBridge(connection: DesktopServerConnection) {
  Electron.ipcMain.on(GET_SERVER_CONNECTION_CHANNEL, (event) => {
    event.returnValue = isFromAppMainFrame(event) ? connection : null;
  });
  Electron.ipcMain.handle(OPEN_EXTERNAL_CHANNEL, (event, url: unknown) => {
    if (!isFromAppMainFrame(event) || typeof url !== "string") return false;
    if (routeAppLink(url)) return true;
    return openExternalUrl(url);
  });
  Electron.ipcMain.handle(OPEN_ATTACHMENT_CHANNEL, (event, file: unknown, mode: unknown) => {
    const window = getMainWindow();
    if (window === null || !isFromAppMainFrame(event)) return false;
    if (!isAttachmentTarget(file) || !isAttachmentMode(mode)) return false;
    return openAttachment(window, connection, file, mode);
  });
  Electron.ipcMain.handle(OPEN_SYSTEM_SETTINGS_CHANNEL, async (event, pane: unknown) => {
    if (!isFromAppMainFrame(event) || !isPane(pane)) return false;
    await Electron.shell.openExternal(SETTINGS_URLS[pane]);
    return true;
  });
  Electron.ipcMain.on(RELAUNCH_CHANNEL, (event) => {
    if (!isFromAppMainFrame(event)) return;
    Electron.app.relaunch();
    Electron.app.quit();
  });
  Electron.ipcMain.on(REPORT_KEEP_WINDOW_ALIVE_CHANNEL, (event, keepAlive: unknown) => {
    if (!isFromAppMainFrame(event) || typeof keepAlive !== "boolean") return;
    setMainWindowKeepAlive(keepAlive);
  });
}

registerAppSchemePrivileges();
handleInboundListening();
handleOpenFiles();
handleUiState(isFromAppMainFrame);
followThemeMode(isFromAppMainFrame);
handleMailLinkHandler(isFromAppMainFrame);
handleLaunchAtLogin(isFromAppMainFrame);
handleCommandLineTool(isFromAppMainFrame);
handleCopyMessageLink(isFromAppMainFrame);
handleRecentFiles(isFromAppMainFrame);
handleUnsubscribePages(isFromAppMainFrame);
handleTextContextMenu((url) => {
  if (!routeAppLink(url)) void openExternalUrl(url);
});
handlePasteAndMatchStyle();
Electron.app.on("open-url", (event, url) => {
  event.preventDefault();
  routeAppLink(url);
});
Electron.app.on("window-all-closed", () => undefined);
Electron.app.on("activate", () => presentMainWindow());
Electron.app.on("did-become-active", () => reopenMainWindowIfTornDown());

const handleNotificationSettings = Effect.gen(function* () {
  const client = yield* DesktopMailClient.DesktopMailClient;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  handleNotificationSetup(isFromAppMainFrame, (appBundleId) =>
    runPromise(
      client[MAIL_METHODS.notificationsSettings]({ appBundleId }).pipe(
        Effect.orElseSucceed(() => ({ app: "unknown", mail: "unknown" }) as const),
      ),
    ),
  );
});

const untilQuit = Effect.callback<void>((resume) => {
  Electron.app.once("before-quit", () => resume(Effect.void));
});

const program = Effect.gen(function* () {
  yield* Effect.promise(() => Electron.app.whenReady());
  yield* Effect.promise(clearAttachmentFolder);
  clearDragFolder();
  const backend = yield* DesktopBackend.DesktopBackend;
  const mailClient = yield* DesktopMailClient.DesktopMailClient;
  const runDesktopEffect = Effect.runForkWith(yield* Effect.context<never>());
  const triggerMailMemoryReclaim = () => {
    if (hasActiveTransientWork()) return;
    runDesktopEffect(
      mailClient[MAIL_METHODS.engineReclaimMailMemory]({}).pipe(
        Effect.catch((error) => Effect.logDebug("Skipped Mail memory reclaim trigger.", error)),
      ),
    );
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      Electron.powerMonitor.on("lock-screen", triggerMailMemoryReclaim);
      Electron.powerMonitor.on("resume", triggerMailMemoryReclaim);
    }),
    () =>
      Effect.sync(() => {
        Electron.powerMonitor.off("lock-screen", triggerMailMemoryReclaim);
        Electron.powerMonitor.off("resume", triggerMailMemoryReclaim);
      }),
  );
  handleBridge(backend.connection);
  yield* Effect.acquireRelease(
    Effect.sync(() => handleAppUpdates(isFromAppMainFrame)),
    (dispose) => Effect.sync(dispose),
  );
  yield* handleNotificationSettings;
  yield* handleAttachmentDrag(isFromAppMainFrame);
  yield* handleAttachmentSaving(isFromAppMainFrame);
  openMainWindow(
    {
      appUrl,
      preloadPath: NodePath.join(__dirname, "preload.cjs"),
      routeAppLink,
      prepareSession: () => {
        if (devServerUrl === undefined) {
          handleAppProtocol(webDirectory, serverOriginOf(backend.connection.socketUrl));
        }
      },
      canTearDownWhenHidden: () => !hasActiveUnsubscribePages(),
      onHiddenTeardown: triggerMailMemoryReclaim,
      onTransientWorkChange: (busy) => {
        runDesktopEffect(
          mailClient[MAIL_METHODS.engineSetUiBusy]({ busy }).pipe(
            Effect.catch((error) => Effect.logDebug("Skipped Mail UI busy report.", error)),
          ),
        );
      },
    },
    !wasOpenedAtLogin() && !startedInBackground,
  );
  yield* Effect.forkScoped(keepInboxBadge);
  if (!startedInBackground) yield* Effect.forkScoped(startMailIfStopped);
  yield* Effect.forkScoped(keepNewMailNotifications);
  yield* untilQuit;
});

const layerBackend = DesktopBackend.layer({
  executablePath: process.execPath,
  serverEntryPath,
}).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)));

const layerDesktop = DesktopMailClient.layer.pipe(Layer.provideMerge(layerBackend));

if (isOnlyCopy) {
  Electron.app.on("second-instance", (_event, argv) => {
    if (!argv.includes(BACKGROUND_ARGUMENT)) presentMainWindow();
  });
  program.pipe(
    Effect.scoped,
    Effect.provide(layerDesktop),
    Effect.ensuring(Effect.sync(() => Electron.app.quit())),
    NodeRuntime.runMain,
  );
} else {
  Electron.app.quit();
}
