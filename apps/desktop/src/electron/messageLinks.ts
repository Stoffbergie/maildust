import {
  AccountId,
  MailboxId,
  MessageId,
  MessageKey,
  type DesktopMessageLinkTarget,
} from "@mailbridge/contracts";
import * as Electron from "electron";

import { COPY_MESSAGE_LINK_CHANNEL, MESSAGE_LINK_CHANNEL } from "../ipc/channels.ts";
import { isHiddenVerification } from "./hiddenVerification.ts";
import { deliverInbound } from "./inbound.ts";
import { createMessageLink, parseMessageLink } from "./messageLinkFormat.ts";

const MAX_TITLE_LENGTH = 500;

type IsTrustedSender = (event: Electron.IpcMainInvokeEvent) => boolean;

function toTarget(link: string): DesktopMessageLinkTarget | null {
  const parsed = parseMessageLink(link);
  if (parsed === null) return null;
  return {
    accountId: AccountId.make(parsed.accountId),
    key: MessageKey.make(parsed.key),
    mailboxId: parsed.mailboxId === null ? null : MailboxId.make(parsed.mailboxId),
    messageId: parsed.messageId === null ? null : MessageId.make(parsed.messageId),
  };
}

/** Opens the message a message link points at. False for anything that is not one. */
export function routeMessageLink(url: string): boolean {
  const target = toTarget(url);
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

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The link for a target the UI sent, or null when it does not make a valid link. */
function linkForTarget(target: unknown): string | null {
  if (typeof target !== "object" || target === null) return null;
  const fields = target as Record<string, unknown>;
  const accountId = optionalString(fields.accountId);
  const key = optionalString(fields.key);
  if (accountId === null || key === null) return null;
  const link = createMessageLink({
    accountId,
    key,
    mailboxId: optionalString(fields.mailboxId),
    messageId: optionalString(fields.messageId),
  });
  return parseMessageLink(link) === null ? null : link;
}

/**
 * Copies a message link as plain text, as a titled link for rich editors such as Notes, and as a
 * bookmark for apps that read one.
 */
export function handleCopyMessageLink(isTrustedSender: IsTrustedSender): void {
  Electron.ipcMain.handle(COPY_MESSAGE_LINK_CHANNEL, (event, target: unknown, title: unknown) => {
    if (!isTrustedSender(event)) return null;
    const link = linkForTarget(target);
    if (link === null) return null;
    const label = typeof title === "string" && title.trim() !== "" ? title.trim() : link;
    const shortLabel = label.slice(0, MAX_TITLE_LENGTH);
    if (!isHiddenVerification) {
      Electron.clipboard.write({
        text: link,
        html: `<a href="${escapeHtml(link)}">${escapeHtml(shortLabel)}</a>`,
        bookmark: shortLabel,
      });
    }
    return link;
  });
}
