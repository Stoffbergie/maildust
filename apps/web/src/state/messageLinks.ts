import {
  MAIL_METHODS,
  type ConversationSummary,
  type MessageId,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { openLatestDetail } from "./openMessage";
import { refOf } from "./scopes";
import { openConversation } from "./selection";

/** The message the last followed link pointed at, which opens unfolded wherever it sits. */
export const linkedMessageAtom = Atom.make<MessageId | null>(null).pipe(Atom.keepAlive);

export function canCopyMessageLink(): boolean {
  return window.mailbridgeDesktop !== undefined && openLatestDetail() !== null;
}

/** Puts a link to the open message on the clipboard; opening it anywhere on the Mac comes back here. */
export async function copyLinkToOpenMessage() {
  const desktop = window.mailbridgeDesktop;
  const detail = openLatestDetail();
  if (desktop === undefined || detail === null) return;
  const { summary } = detail;
  const title = summary.subject === "" ? "Email" : summary.subject;
  const link = await desktop.copyMessageLink(
    { accountId: summary.accountId, message: refOf(summary) },
    title,
  );
  showToast(
    link === null ? { title: "Couldn't copy a link", tone: "error" } : { title: "Link copied" },
  );
}

function rowFor(summary: MessageSummary): ConversationSummary {
  return {
    conversationId: summary.conversationId,
    latest: summary,
    messageCount: 1,
    unreadCount: summary.isRead ? 0 : 1,
    isFlagged: summary.isFlagged,
    hasAttachments: summary.hasAttachments,
    participants: [summary.from],
    members: [
      {
        id: summary.id,
        key: summary.key,
        identity: summary.identity,
        mailboxId: summary.mailboxId,
        labels: summary.labels,
        isRead: summary.isRead,
        isFlagged: summary.isFlagged,
      },
    ],
  };
}

/** Opens the message a clicked message link points at, wherever it is now. */
export function startFollowingMessageLinks(): () => void {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return () => undefined;
  return desktop.onMessageLink((target) => {
    void runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesDetail]({ message: target.message }),
      ),
    ).then((exit) => {
      if (Exit.isFailure(exit)) {
        showToast({
          title: "That email isn't here any more",
          description: "It may have been deleted in Mail.",
          tone: "error",
        });
        return;
      }
      appAtomRegistry.set(linkedMessageAtom, exit.value.summary.id);
      openConversation(rowFor(exit.value.summary));
    });
  });
}
