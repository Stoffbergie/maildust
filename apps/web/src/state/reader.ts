import {
  MAIL_METHODS,
  type AttachmentId,
  type AttachmentContent,
  type ConversationId,
  type MailChange,
  type MessageRef,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { mailRuntime, runMail } from "../rpc/runtime";
import { rememberAddresses } from "./contacts";
import { type MessageRefKey, messageRefFromKey, messageRefKey, refOf } from "./scopes";

const WARM_TTL = "5 minutes";

const liveDetails = new Set<MessageRefKey>();
const liveConversations = new Set<ConversationId>();

/** A message's full detail. Kept warm for a few minutes after it leaves the screen. */
export const messageDetailFamily = Atom.family((refKey: MessageRefKey) =>
  mailRuntime
    .atom((get) => {
      liveDetails.add(refKey);
      get.addFinalizer(() => liveDetails.delete(refKey));
      return MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesDetail]({ message: messageRefFromKey(refKey) }),
      ).pipe(
        Effect.tap((detail) =>
          Effect.sync(() => rememberAddresses([...detail.to, ...detail.cc, ...detail.replyTo])),
        ),
      );
    })
    .pipe(Atom.setIdleTTL(WARM_TTL)),
);

export const conversationFamily = Atom.family((conversationId: ConversationId) =>
  mailRuntime
    .atom((get) => {
      liveConversations.add(conversationId);
      get.addFinalizer(() => liveConversations.delete(conversationId));
      return MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesConversation]({ conversationId }),
      );
    })
    .pipe(Atom.setIdleTTL(WARM_TTL)),
);

export function detailAtomFor(message: MessageSummary) {
  return messageDetailFamily(messageRefKey(refOf(message)));
}

/** Starts loading a message and its conversation, for a row under the pointer. */
export function prefetchMessage(message: MessageSummary) {
  appAtomRegistry.get(detailAtomFor(message));
  appAtomRegistry.get(conversationFamily(message.conversationId));
}

function detailIsAffected(refKey: MessageRefKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const ref = messageRefFromKey(refKey);
  return (
    change.messageKeys.includes(ref.key) ||
    change.messageIds.includes(ref.id) ||
    change.removedMessageIds.includes(ref.id)
  );
}

/** Refreshes loaded messages and conversations a change touched; `null` means all of them. */
export function refreshReaderForChange(change: Extract<MailChange, { _tag: "changed" }> | null) {
  for (const refKey of Array.from(liveDetails)) {
    if (change === null || detailIsAffected(refKey, change)) {
      appAtomRegistry.refresh(messageDetailFamily(refKey));
    }
  }
  for (const conversationId of Array.from(liveConversations)) {
    appAtomRegistry.refresh(conversationFamily(conversationId));
  }
}

export function refreshConversation(conversationId: ConversationId) {
  if (liveConversations.has(conversationId)) {
    appAtomRegistry.refresh(conversationFamily(conversationId));
  }
}

export function fetchAttachment(
  message: MessageRef,
  attachmentId: AttachmentId,
): Promise<Exit.Exit<AttachmentContent, unknown>> {
  return runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.messagesAttachment]({ message, attachmentId }),
    ),
  );
}
