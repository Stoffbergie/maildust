import {
  MAIL_METHODS,
  type ConversationSummary,
  type MessageId,
  type MessageSummary,
  type MessageDetail,
} from "@maildust/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { actOnOpenDetail, openDetailMight } from "./openMessage";
import { refOf } from "./scopes";
import { openConversation } from "./selection";

/** The message the last followed link pointed at, which opens unfolded wherever it sits. */
export const linkedMessageAtom = Atom.make<MessageId | null>(null).pipe(Atom.keepAlive);

export function canCopyMessageLink(): boolean {
  return window.maildustDesktop !== undefined && openDetailMight(() => true);
}

/** Puts a link to the open message on the clipboard; opening it anywhere on the Mac comes back here. */
export function copyLinkToOpenMessage(): Promise<void> {
  return actOnOpenDetail("copy-link", copyLinkTo);
}

async function copyLinkTo(detail: MessageDetail) {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return;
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
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return () => undefined;
  return desktop.onMessageLink((target) => {
    void runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesSummaries]({ messages: [target.message] }),
      ),
    ).then((exit) => {
      const summary = Exit.isSuccess(exit) ? (exit.value[0] ?? null) : null;
      if (summary === null) {
        showToast({
          title: "That email isn't here any more",
          description: "It may have been deleted in Mail.",
          tone: "error",
        });
        return;
      }
      appAtomRegistry.set(linkedMessageAtom, summary.id);
      openConversation(rowFor(summary));
    });
  });
}
