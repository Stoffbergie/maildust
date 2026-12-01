import type { MessageKey } from "@mailbridge/contracts";
import * as Electron from "electron";

import { messageLinkTarget } from "../electron/messageLinks.ts";
import { SUMMARY_ID_PREFIX } from "./newMailRules.ts";
import type { NotificationTarget, Notifier } from "./notifier.ts";

/** Kept so their clicks arrive: a notification nothing holds stops reporting them. */
const shown = new Map<string, Electron.Notification>();

function keep(id: string, notification: Electron.Notification, onClick: () => void): void {
  shown.set(id, notification);
  notification.on("click", () => {
    shown.delete(id);
    onClick();
  });
  notification.on("close", () => shown.delete(id));
  notification.on("failed", () => shown.delete(id));
}

/**
 * Posts through macOS's notification center, so Focus and each app's notification settings
 * apply. Only use it once the user has let Mailbridge notify: the first notification object makes
 * macOS ask.
 */
export const electronNotifier: Notifier = {
  post: (mail, onClick) => {
    const notification = new Electron.Notification({
      id: mail.id,
      title: mail.title,
      ...(mail.subtitle === null ? {} : { subtitle: mail.subtitle }),
      body: mail.body,
      ...(mail.threadId === null ? {} : { groupId: mail.threadId }),
    });
    keep(mail.id, notification, onClick);
    notification.show();
  },
  withdraw: (id) => {
    shown.get(id)?.close();
    shown.delete(id);
    Electron.Notification.remove(id);
  },
};

function targetOf(id: string): NotificationTarget | null {
  if (id.startsWith(SUMMARY_ID_PREFIX)) return { _tag: "inbox" };
  const link = messageLinkTarget(id);
  if (link === null) return null;
  return { _tag: "message", link };
}

/**
 * Picks up the notifications an earlier run left in Notification Center, so clicking one still
 * opens its email, and returns the single-email ones so reading their email takes them away. Only
 * once the user has let Mailbridge notify.
 */
export async function keepEarlierNotifications(
  open: (target: NotificationTarget) => void,
): Promise<Array<{ readonly id: string; readonly key: MessageKey }>> {
  const delivered = await Electron.Notification.getHistory().catch(() => []);
  const singles: Array<{ readonly id: string; readonly key: MessageKey }> = [];
  for (const notification of delivered) {
    const target = targetOf(notification.id);
    if (target === null || shown.has(notification.id)) continue;
    keep(notification.id, notification, () => open(target));
    if (target._tag === "message")
      singles.push({ id: notification.id, key: target.link.message.key });
  }
  return singles;
}
