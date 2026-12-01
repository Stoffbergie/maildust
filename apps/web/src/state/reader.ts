import {
  MAIL_METHODS,
  type AttachmentId,
  type AttachmentContent,
  type ConversationId,
  type ConversationSummary,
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
import { sizePictures } from "./pictureSizes";
import {
  type ListKey,
  type MessageRefKey,
  type ScopeKey,
  listSourceFromKey,
  messageRefFromKey,
  messageRefKey,
  refOf,
  scopeFromKey,
} from "./scopes";

const WARM_TTL = "5 minutes";

/** A message's ref as a string. */
type DetailKey = MessageRefKey;

const liveDetails = new Set<DetailKey>();
const liveConversations = new Set<ConversationViewKey>();

/**
 * The message bodies whose pictures have been sized, or have had their short wait, so the reader
 * can lay each out once. A message is ready to use before this; only showing its body waits.
 */
const sizedBodiesAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);

/**
 * Names one body of one message. A message whose body arrives later, once Mail has downloaded
 * it, is a different body and is sized again.
 */
function bodyMark(key: DetailKey, html: string | null): string {
  if (html === null) return `${key}|none`;
  let hash = 0;
  for (let index = 0; index < html.length; index += 1) {
    hash = (Math.imul(hash, 31) + html.charCodeAt(index)) | 0;
  }
  return `${key}|${html.length}|${hash}`;
}

function markSized(mark: string) {
  appAtomRegistry.update(sizedBodiesAtom, (current) =>
    current.has(mark) ? current : new Set(current).add(mark),
  );
}

/** A message's full detail. Kept warm for a few minutes after it leaves the screen. */
export const messageDetailFamily = Atom.family((key: DetailKey) =>
  mailRuntime
    .atom((get) => {
      liveDetails.add(key);
      get.addFinalizer(() => liveDetails.delete(key));
      const message = messageRefFromKey(key);
      return MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesDetail]({ message }),
      ).pipe(
        Effect.tap((detail) =>
          Effect.sync(() => rememberAddresses([...detail.to, ...detail.cc, ...detail.replyTo])),
        ),
        Effect.tap((detail) =>
          Effect.sync(() => {
            const mark = bodyMark(key, detail.body.html);
            void sizePictures(detail.body.html).then(() => markSized(mark));
          }),
        ),
      );
    })
    .pipe(Atom.setIdleTTL(WARM_TTL)),
);

/** A conversation as one list sees it: by its id and the scope of that list. */
export type ConversationViewKey = string;

export function conversationViewKey(
  conversationId: ConversationId,
  listKey: ListKey,
): ConversationViewKey {
  return JSON.stringify([conversationId, listSourceFromKey(listKey).scopeKey]);
}

function parseViewKey(key: ConversationViewKey) {
  const [conversationId, scopeKey] = JSON.parse(key) as [ConversationId, ScopeKey | null];
  return { conversationId, scopeKey };
}

export const conversationFamily = Atom.family((viewKey: ConversationViewKey) =>
  mailRuntime
    .atom((get) => {
      liveConversations.add(viewKey);
      get.addFinalizer(() => liveConversations.delete(viewKey));
      const { conversationId, scopeKey } = parseViewKey(viewKey);
      const scopeInput = scopeKey === null ? {} : { scope: scopeFromKey(scopeKey) };
      return MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesConversation]({ conversationId, ...scopeInput }),
      );
    })
    .pipe(Atom.setIdleTTL(WARM_TTL)),
);

export function detailAtomFor(message: Pick<MessageSummary, "id" | "key" | "mailboxId">) {
  return messageDetailFamily(messageRefKey(refOf(message)));
}

/** Starts loading a conversation and its newest message, for a row the keyboard is near. */
export function prefetchConversation(row: ConversationSummary, listKey: ListKey) {
  appAtomRegistry.get(detailAtomFor(row.latest));
  appAtomRegistry.get(conversationFamily(conversationViewKey(row.conversationId, listKey)));
}

function detailIsAffected(key: DetailKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const ref = messageRefFromKey(key);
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
  for (const viewKey of Array.from(liveConversations)) {
    appAtomRegistry.refresh(conversationFamily(viewKey));
  }
}

export function refreshConversation(conversationId: ConversationId) {
  for (const viewKey of Array.from(liveConversations)) {
    if (parseViewKey(viewKey).conversationId === conversationId) {
      appAtomRegistry.refresh(conversationFamily(viewKey));
    }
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

/** Whether the body a message has now can be laid out once: its pictures are sized. */
const bodySizedFamily = Atom.family((key: DetailKey) =>
  Atom.make((get) => {
    const detail = get(messageDetailFamily(key));
    if (detail._tag !== "Success") return detail._tag === "Failure";
    return get(sizedBodiesAtom).has(bodyMark(key, detail.value.body.html));
  }),
);

export function bodySizedAtomFor(message: Pick<MessageSummary, "id" | "key" | "mailboxId">) {
  return bodySizedFamily(messageRefKey(refOf(message)));
}

const alwaysReadyAtom = Atom.make(true);

const readinessFamily = Atom.family((key: string) => {
  const { viewKey, ref } = JSON.parse(key) as {
    readonly viewKey: ConversationViewKey;
    readonly ref: MessageRefKey;
  };
  return Atom.make((get) => {
    const conversation = get(conversationFamily(viewKey));
    const detail = get(messageDetailFamily(ref));
    if (conversation._tag === "Initial" || detail._tag === "Initial") return false;
    return get(bodySizedFamily(ref));
  });
});

/**
 * Whether a conversation and its newest message have arrived, with that message's pictures sized,
 * so it can be drawn whole and stay where it is drawn.
 */
export function conversationReadyAtom(row: ConversationSummary | null, listKey: ListKey) {
  if (row === null) return alwaysReadyAtom;
  return readinessFamily(
    JSON.stringify({
      viewKey: conversationViewKey(row.conversationId, listKey),
      ref: messageRefKey(refOf(row.latest)),
    }),
  );
}
