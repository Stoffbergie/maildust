import {
  MAIL_METHODS,
  MAX_ACTION_MESSAGES,
  type ConversationId,
  type MessageRef,
  type MessageSummary,
  type MessageDetail,
} from "@mailbridge/contracts";
import * as Exit from "effect/Exit";

import { displayName } from "../lib/addresses";
import { showToast, toastManager } from "../lib/toasts";
import { pluralize } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { actOnMessages } from "./actions";
import { mailboxes } from "./mailData";
import { actOnOpenDetail } from "./openMessage";
import { refOf } from "./scopes";
import { openConversationAtom, resolvedSelectionAtom, stepPastRows } from "./selection";

const TOAST_ID = "sweep";

function findSender(message: MessageRef) {
  return runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.sweepFindSender]({ message })),
  );
}

/** Every inbox message the sender of this message wrote, across accounts, or null when unknown. */
export async function findSenderMail(
  message: MessageRef,
): Promise<ReadonlyArray<MessageRef> | null> {
  const found = await findSender(message);
  if (Exit.isFailure(found)) return null;
  return found.value.messages;
}

/**
 * A message a sweep found, as a summary an action can carry. The sweep gives only where each
 * message is; the account comes from its mailbox, and the rest stays as the open message.
 */
export function asSummary(ref: MessageRef, template: MessageSummary): MessageSummary {
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  const accountId = all.find((mailbox) => mailbox.id === ref.mailboxId)?.accountId;
  return {
    ...template,
    id: ref.id,
    key: ref.key,
    mailboxId: ref.mailboxId,
    accountId: accountId ?? template.accountId,
    labels: [],
  };
}

/** The messages that are in an inbox now, as their own mailbox or as an Inbox label. */
export function inInboxOnly(
  messages: ReadonlyArray<MessageSummary>,
): ReadonlyArray<MessageSummary> {
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  const inboxIds = new Set<string>(
    all.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  return messages.filter(
    (message) =>
      inboxIds.has(message.mailboxId) || message.labels.some((label) => inboxIds.has(label)),
  );
}

/** The rows on screen a sweep empties: every message in them is one it takes. */
export function conversationsEmptiedBy(ids: ReadonlySet<string>): ReadonlySet<ConversationId> {
  const { rows } = appAtomRegistry.get(resolvedSelectionAtom);
  return new Set(
    rows
      .filter((row) => row.members.every((member) => ids.has(member.id)))
      .map((row) => row.conversationId),
  );
}

/**
 * Settles every inbox conversation the open message's sender is in, across accounts, as one
 * action that undo takes back. A large sender shows how far it has got.
 */
export function sweepOpenSender(): Promise<void> {
  return actOnOpenDetail("sweep-sender", sweepSenderOf);
}

async function sweepSenderOf(detail: MessageDetail) {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null) return;
  const sender = displayName(detail.summary.from);
  const found = await findSender(refOf(detail.summary));
  if (Exit.isFailure(found)) {
    showToast({ title: `Couldn't find mail from ${sender}`, tone: "error" });
    return;
  }
  const { messages, conversations } = found.value;
  if (messages.length === 0) return;
  const targets = messages.map((ref) => asSummary(ref, detail.summary));
  stepPastRows(conversationsEmptiedBy(new Set(messages.map((ref) => ref.id))), "app");
  const label = `Settled ${pluralize(conversations, "conversation")} from ${sender}`;
  const large = messages.length > MAX_ACTION_MESSAGES;
  if (large) {
    showToast({
      id: TOAST_ID,
      title: `Settling mail from ${sender}`,
      description: `0 of ${messages.length.toLocaleString()}`,
      timeout: 0,
    });
  }
  await actOnMessages({ _tag: "archive" }, targets, {
    label,
    onProgress: (done, total) => {
      if (!large || done >= total) return;
      showToast({
        id: TOAST_ID,
        title: `Settling mail from ${sender}`,
        description: `${done.toLocaleString()} of ${total.toLocaleString()}`,
        timeout: 0,
      });
    },
  });
  if (large) toastManager.close(TOAST_ID);
}
