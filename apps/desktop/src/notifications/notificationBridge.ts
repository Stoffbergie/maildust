import type {
  ConversationId,
  DesktopBridge,
  DesktopNotificationSetup,
  DesktopUnsubscribe,
} from "@mailbridge/contracts";
import { ipcRenderer } from "electron";

import {
  ALLOW_NOTIFICATIONS_CHANNEL,
  GET_NOTIFICATION_SETUP_CHANNEL,
  OPEN_INBOX_CHANNEL,
  REPORT_OPEN_CONVERSATION_CHANNEL,
} from "./channels.ts";

type ListenInbound = <Payload>(
  channel: string,
  listener: (payload: Payload) => void,
) => DesktopUnsubscribe;

/** The preload's part of new-mail notifications, spread into `window.mailbridgeDesktop`. */
export function makeNotificationBridge(
  listenInbound: ListenInbound,
): Pick<
  DesktopBridge,
  "getNotificationSetup" | "allowNotifications" | "reportOpenConversation" | "onOpenInbox"
> {
  return {
    getNotificationSetup: () =>
      ipcRenderer.invoke(GET_NOTIFICATION_SETUP_CHANNEL) as Promise<DesktopNotificationSetup>,
    allowNotifications: () =>
      ipcRenderer.invoke(ALLOW_NOTIFICATIONS_CHANNEL) as Promise<DesktopNotificationSetup>,
    reportOpenConversation: (conversationId: ConversationId | null) =>
      ipcRenderer.send(REPORT_OPEN_CONVERSATION_CHANNEL, conversationId),
    onOpenInbox: (listener) => listenInbound<null>(OPEN_INBOX_CHANNEL, () => listener()),
  };
}
