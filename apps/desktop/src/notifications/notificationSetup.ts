// @effect-diagnostics nodeBuiltinImport:off -- Reads the running app's own Info.plist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ConversationId,
  type DesktopNotificationSetup,
  type NotificationSettings,
} from "@mailbridge/contracts";
import * as Electron from "electron";

import { isHiddenVerification } from "../electron/hiddenVerification.ts";
import { readJsonFile, userDataFile, writeJsonFile } from "../electron/jsonFile.ts";
import { getMainWindow } from "../electron/mainWindow.ts";
import {
  ALLOW_NOTIFICATIONS_CHANNEL,
  GET_NOTIFICATION_SETUP_CHANNEL,
  REPORT_OPEN_CONVERSATION_CHANNEL,
} from "./channels.ts";

const FILE_NAME = "notifications.json";
const BUNDLE_ID_PATTERN = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/;
/** Asked for when the app's own identifier cannot be read, to learn Mail's setting alone. */
const MAIL_ONLY_BUNDLE_ID = "app.mailbridge.unknown";

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => boolean;
type ReadSettings = (appBundleId: string) => Promise<NotificationSettings>;

function readAsked(): boolean {
  const stored = readJsonFile(userDataFile(FILE_NAME));
  return (
    typeof stored === "object" && stored !== null && "asked" in stored && stored.asked === true
  );
}

let askedCache: boolean | null = null;
let openConversation: ConversationId | null = null;
const askedListeners: Array<() => void> = [];

/** Read on first use, after the verification run has moved the data folder. */
function isAsked(): boolean {
  if (askedCache === null) askedCache = readAsked();
  return askedCache;
}

/** Resolves once the user has let Mailbridge ask to notify, now or on an earlier run. */
export function whenNotificationsAsked(): Promise<void> {
  if (isAsked()) return Promise.resolve();
  return new Promise((resolve) => askedListeners.push(resolve));
}

function markAsked(): void {
  if (isAsked()) return;
  askedCache = true;
  writeJsonFile(userDataFile(FILE_NAME), { asked: true });
  for (const listener of askedListeners.splice(0)) listener();
}

/** The identifier macOS files this app's notification setting under, from its own Info.plist. */
function ownBundleId(): string | null {
  const infoPath = NodePath.join(NodePath.dirname(process.execPath), "..", "Info.plist");
  try {
    return BUNDLE_ID_PATTERN.exec(NodeFS.readFileSync(infoPath, "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Whether new mail in this conversation would arrive in front of the user, who sees it come in. */
export function isConversationInFront(conversationId: ConversationId): boolean {
  const window = getMainWindow();
  if (window === null || !window.isVisible() || window.isMinimized() || !window.isFocused()) {
    return false;
  }
  return openConversation === conversationId;
}

/**
 * Lets the first-run step read and set up new-mail notifications. The system's prompt appears only
 * when the user presses the step's button: nothing here makes a notification before that.
 */
export function handleNotificationSetup(
  isTrustedSender: IsTrustedSender,
  readSettings: ReadSettings,
): void {
  const bundleId = ownBundleId();

  const readSetup = async (): Promise<DesktopNotificationSetup> => {
    if (isHiddenVerification)
      return { permission: isAsked() ? "allowed" : "notAsked", mail: "unknown" };
    const settings = await readSettings(bundleId ?? MAIL_ONLY_BUNDLE_ID);
    if (bundleId === null) return { permission: "unknown", mail: settings.mail };
    if (settings.app === "allowed") markAsked();
    return { permission: settings.app, mail: settings.mail };
  };

  Electron.ipcMain.handle(GET_NOTIFICATION_SETUP_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    return readSetup();
  });
  Electron.ipcMain.handle(ALLOW_NOTIFICATIONS_CHANNEL, (event) => {
    if (!isTrustedSender(event)) return null;
    if (!isHiddenVerification) Electron.Notification.isSupported();
    markAsked();
    return readSetup();
  });
  Electron.ipcMain.on(REPORT_OPEN_CONVERSATION_CHANNEL, (event, conversationId: unknown) => {
    if (!isTrustedSender(event)) return;
    if (typeof conversationId === "string" && conversationId !== "") {
      openConversation = ConversationId.make(conversationId);
    } else {
      openConversation = null;
    }
  });
}
