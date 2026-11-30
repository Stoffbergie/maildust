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
const REMOTE_IMAGES_SUFFIX = "|remote";

/** A message's ref as a string, with whether its remote images are loaded. */
type DetailKey = string;

const liveDetails = new Set<DetailKey>();
const liveConversations = new Set<ConversationId>();

function detailKey(refKey: MessageRefKey, allowRemoteImages: boolean): DetailKey {
  return allowRemoteImages ? `${refKey}${REMOTE_IMAGES_SUFFIX}` : refKey;
}

function parseDetailKey(key: DetailKey) {
  const allowRemoteImages = key.endsWith(REMOTE_IMAGES_SUFFIX);
  const refKey = allowRemoteImages ? key.slice(0, -REMOTE_IMAGES_SUFFIX.length) : key;
  return { ref: messageRefFromKey(refKey), allowRemoteImages };
}

/**
 * Messages whose remote images the user chose to load, for this session, by the stored message
 * rather than its Message-ID, which another message can share. Nothing else loads remote content.
 */
export const remoteImagesAllowedAtom = Atom.make<ReadonlySet<MessageRefKey>>(
  new Set<MessageRefKey>(),
).pipe(Atom.keepAlive);

export function remoteImagesKey(message: MessageSummary): MessageRefKey {
  return messageRefKey(refOf(message));
}

export function allowRemoteImages(message: MessageSummary) {
  appAtomRegistry.update(remoteImagesAllowedAtom, (current) =>
    new Set(current).add(remoteImagesKey(message)),
  );
}

/** A message's full detail. Kept warm for a few minutes after it leaves the screen. */
export const messageDetailFamily = Atom.family((key: DetailKey) =>
  mailRuntime
    .atom((get) => {
      liveDetails.add(key);
      get.addFinalizer(() => liveDetails.delete(key));
      const { ref, allowRemoteImages: remote } = parseDetailKey(key);
      const input = remote ? { message: ref, allowRemoteImages: true } : { message: ref };
      return MailClient.MailClient.use((client) => client[MAIL_METHODS.messagesDetail](input)).pipe(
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

export function detailAtomFor(message: MessageSummary, allowRemote = false) {
  return messageDetailFamily(detailKey(messageRefKey(refOf(message)), allowRemote));
}

/** Starts loading a message and its conversation, for a row under the pointer. */
export function prefetchMessage(message: MessageSummary) {
  appAtomRegistry.get(detailAtomFor(message));
  appAtomRegistry.get(conversationFamily(message.conversationId));
}

function detailIsAffected(key: DetailKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const { ref } = parseDetailKey(key);
  return (
    change.messageKeys.includes(ref.key) ||
    change.messageIds.includes(ref.id) ||
    change.removedMessageIds.includes(ref.id)
  );
}

/** Refreshes loaded messages and conversations a change touched; `null` means all of them. */
export function refreshReaderForChange(change: Extract<MailChange, { _tag: "changed" }> | null) {
  for (const key of Array.from(liveDetails)) {
    if (change === null || detailIsAffected(key, change)) {
      appAtomRegistry.refresh(messageDetailFamily(key));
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
