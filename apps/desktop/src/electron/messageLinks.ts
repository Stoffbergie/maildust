import {
  AccountId,
  MailboxId,
  MessageId,
  MessageKey,
  type DesktopMessageLinkTarget,
} from "@maildust/contracts";
import * as Electron from "electron";

import { COPY_MESSAGE_LINK_CHANNEL, MESSAGE_LINK_CHANNEL } from "../ipc/channels.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";
import { deliverInbound } from "./inbound.ts";
import { linkForTarget, parseMessageLink } from "@maildust/shared/messageLinkFormat";

const MAX_TITLE_LENGTH = 500;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

/** The message a message link points at, or null for anything that is not one. */
export function messageLinkTarget(link: string): DesktopMessageLinkTarget | null {
  const fields = parseMessageLink(link);
  if (fields === null) return null;
  return {
    accountId: AccountId.make(fields.accountId),
    message: {
      id: MessageId.make(fields.messageId),
      key: MessageKey.make(fields.key),
      mailboxId: MailboxId.make(fields.mailboxId),
    },
  };
}

/** Opens the message a message link points at. False for anything that is not one. */
export function routeMessageLink(url: string): boolean {
  const target = messageLinkTarget(url);
  if (target === null) return false;
  deliverInbound(MESSAGE_LINK_CHANNEL, target);
  return true;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Copies a message link as plain text, as a titled link for rich editors such as Notes, and as a
 * bookmark for apps that read one. The development verification run builds the link without
 * touching the clipboard.
 */
export function handleCopyMessageLink(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(
    COPY_MESSAGE_LINK_CHANNEL,
    async (event, target: unknown, title: unknown) => {
      if (!isTrustedSender(event)) return null;
      const link = linkForTarget(target);
      if (link === null) return null;
      const trimmedTitle = typeof title === "string" ? title.trim() : "";
      const label = (trimmedTitle === "" ? link : trimmedTitle).slice(0, MAX_TITLE_LENGTH);
      if (isHiddenVerification) return link;
      const item = new Electron.ClipboardItem({
        "text/plain": link,
        "text/html": `<a href="${escapeHtml(link)}">${escapeHtml(label)}</a>`,
        "electron application/bookmark": { title: label, url: link },
      });
      await Electron.clipboard.write([item]);
      return link;
    },
  );
}
