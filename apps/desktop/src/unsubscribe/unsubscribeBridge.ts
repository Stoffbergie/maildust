import type { DesktopBridge, DesktopUnsubscribePageRequest } from "@mailbridge/contracts";
import { ipcRenderer } from "electron";

import {
  CLOSE_UNSUBSCRIBE_PAGE_CHANNEL,
  RUN_UNSUBSCRIBE_PAGE_CHANNEL,
  SHOW_UNSUBSCRIBE_PAGE_CHANNEL,
} from "./channels.ts";

/** The preload's part of the unsubscribe page method, spread into `window.mailbridgeDesktop`. */
export const unsubscribePageBridge: Pick<
  DesktopBridge,
  "runUnsubscribePage" | "showUnsubscribePage" | "closeUnsubscribePage"
> = {
  runUnsubscribePage: (request: DesktopUnsubscribePageRequest) =>
    ipcRenderer.invoke(RUN_UNSUBSCRIBE_PAGE_CHANNEL, request),
  showUnsubscribePage: (pageId: string) =>
    ipcRenderer.invoke(SHOW_UNSUBSCRIBE_PAGE_CHANNEL, pageId),
  closeUnsubscribePage: (pageId: string) =>
    ipcRenderer.send(CLOSE_UNSUBSCRIBE_PAGE_CHANNEL, pageId),
};
