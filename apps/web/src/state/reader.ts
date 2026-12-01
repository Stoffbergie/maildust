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
import { bodyFingerprint, prepareResources } from "./messageResources";
import { sizePictures } from "./pictureSizes";
import { type MessageRefKey, messageRefFromKey, messageRefKey, refOf } from "./scopes";

/**
 * How long a message or conversation nothing holds stays loaded. The reader holds what it shows
 * and warming holds what is near, under its own size limit, so this only bridges a moment.
 */
const WARM_TTL = "20 seconds";

/** A message's ref as a string. */
type DetailKey = MessageRefKey;

const liveDetails = new Set<DetailKey>();
const liveConversations = new Set<ConversationId>();

/**
 * The body each loaded message has been prepared for: its pictures sized and its style sheets
 * and fonts kept, or given their short wait, so the reader can lay it out once. A message is
 * ready to use before this; only showing its body waits. A mark goes with its message.
 */
const preparedBodies = new Map<DetailKey, string>();
/** The body each loaded message has now, which a finished preparation must match to count. */
const currentBodies = new Map<DetailKey, string>();
const preparedVersionAtom = Atom.make(0).pipe(Atom.keepAlive);

/**
 * Names one body. A message whose body arrives later, once Mail has downloaded it, is a
 * different body and is prepared again.
 */
function bodyMark(html: string | null): string {
  return html === null ? "none" : bodyFingerprint(html);
}

/**
 * Lets a prepared mark go with its message's data. A message that is only refreshed is built
 * again at once and keeps its mark, so a shown conversation does not lose its readiness.
 */
function forgetPreparedUnlessLive(key: DetailKey) {
  if (liveDetails.has(key)) return;
  currentBodies.delete(key);
  if (!preparedBodies.delete(key)) return;
  appAtomRegistry.update(preparedVersionAtom, (version) => version + 1);
}

/** Marks a body prepared, unless the message has another body by the time it finishes. */
function markPrepared(key: DetailKey, mark: string) {
  if (!liveDetails.has(key) || currentBodies.get(key) !== mark) return;
  if (preparedBodies.get(key) === mark) return;
  preparedBodies.set(key, mark);
  appAtomRegistry.update(preparedVersionAtom, (version) => version + 1);
}

function prepareBody(html: string | null): Promise<void> {
  if (html === null) return Promise.resolve();
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return Promise.all([sizePictures(parsed), prepareResources(html, parsed)]).then(() => undefined);
}

/** A message's full detail. Kept warm for a few minutes after it leaves the screen. */
export const messageDetailFamily = Atom.family((key: DetailKey) =>
  mailRuntime
    .atom((get) => {
      liveDetails.add(key);
      get.addFinalizer(() => {
        liveDetails.delete(key);
        queueMicrotask(() => forgetPreparedUnlessLive(key));
      });
      const message = messageRefFromKey(key);
      return MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesDetail]({ message }),
      ).pipe(
        Effect.tap((detail) =>
          Effect.sync(() => rememberAddresses([...detail.to, ...detail.cc, ...detail.replyTo])),
        ),
        Effect.tap((detail) =>
          Effect.sync(() => {
            const mark = bodyMark(detail.body.html);
            currentBodies.set(key, mark);
            void prepareBody(detail.body.html).then(() => markPrepared(key, mark));
          }),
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

function sameMessage(left: MessageSummary, right: MessageSummary): boolean {
  return left.id === right.id || (left.key === right.key && left.accountId === right.accountId);
}

function olderFirst(left: MessageSummary, right: MessageSummary): number {
  if (left.receivedAt !== right.receivedAt) return left.receivedAt < right.receivedAt ? -1 : 1;
  return Number(left.id) - Number(right.id);
}

/**
 * A conversation's messages, oldest first, with the row's own copy of the message it shows for
 * the conversation in place of the server's.
 */
export function conversationMessages(
  focus: MessageSummary,
  fromServer: ReadonlyArray<MessageSummary>,
): ReadonlyArray<MessageSummary> {
  const hasFocus = fromServer.some((message) => sameMessage(message, focus));
  const withFocus = fromServer.map((message) => (sameMessage(message, focus) ? focus : message));
  return (hasFocus ? withFocus : [...fromServer, focus]).toSorted(olderFirst);
}

/**
 * The message a conversation shows open as its newest, whichever way it is ordered: the one a
 * reply, the code and link keys and a copied link use unless the user points at another.
 */
export function newestMessage(
  focus: MessageSummary,
  fromServer: ReadonlyArray<MessageSummary>,
): MessageSummary {
  return conversationMessages(focus, fromServer).at(-1) ?? focus;
}

export function detailAtomFor(message: Pick<MessageSummary, "id" | "key" | "mailboxId">) {
  return messageDetailFamily(messageRefKey(refOf(message)));
}

/**
 * A conversation that shows more messages than this is kept warm as data and laid out only when
 * it is opened: all of its messages, not only those the list matched.
 */
const MAX_PREPARED_MESSAGES = 20;
/** Nor is one whose messages that open are larger than this, together, in characters of HTML. */
const MAX_PREPARED_BODY_CHARACTERS = 250_000;

/** Starts loading a conversation and its newest message, for a row the keyboard is near. */
export function prefetchConversation(row: ConversationSummary) {
  appAtomRegistry.get(detailAtomFor(row.latest));
  appAtomRegistry.get(conversationFamily(row.conversationId));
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

/** Whether the body a message has now can be laid out once: its pictures are sized. */
const bodySizedFamily = Atom.family((key: DetailKey) =>
  Atom.make((get) => {
    const detail = get(messageDetailFamily(key));
    if (detail._tag !== "Success") return detail._tag === "Failure";
    get(preparedVersionAtom);
    return preparedBodies.get(key) === bodyMark(detail.value.body.html);
  }),
);

export function bodySizedAtomFor(message: Pick<MessageSummary, "id" | "key" | "mailboxId">) {
  return bodySizedFamily(messageRefKey(refOf(message)));
}

const alwaysReadyAtom = Atom.make(true);

const readinessFamily = Atom.family((key: string) => {
  const { conversationId, latest } = JSON.parse(key) as {
    readonly conversationId: ConversationId;
    readonly latest: MessageSummary;
  };
  return Atom.make((get) => {
    const conversation = get(conversationFamily(conversationId));
    if (conversation._tag === "Initial") return false;
    const fromServer = conversation._tag === "Success" ? conversation.value.messages : [];
    const newest = messageRefKey(refOf(newestMessage(latest, fromServer)));
    if (get(messageDetailFamily(newest))._tag === "Initial") return false;
    return get(bodySizedFamily(newest));
  });
});

/**
 * Whether a conversation and the message it shows open as its newest have arrived, with that
 * message's pictures sized, so it can be drawn whole and stay where it is drawn.
 */
const lightnessFamily = Atom.family((key: string) => {
  const { conversationId, latest } = JSON.parse(key) as {
    readonly conversationId: ConversationId;
    readonly latest: MessageSummary;
  };
  return Atom.make((get) => {
    const conversation = get(conversationFamily(conversationId));
    if (conversation._tag === "Initial") return false;
    const fromServer = conversation._tag === "Success" ? conversation.value.messages : [];
    const messages = conversationMessages(latest, fromServer);
    if (messages.length > MAX_PREPARED_MESSAGES) return false;
    const newest = messages.at(-1) ?? latest;
    const opened = messages.filter((message) => message.id === newest.id || !message.isRead);
    let characters = 0;
    for (const message of opened) {
      const detail = get(messageDetailFamily(messageRefKey(refOf(message))));
      if (detail._tag === "Initial") return false;
      if (detail._tag === "Success") characters += detail.value.body.html?.length ?? 0;
    }
    return characters <= MAX_PREPARED_BODY_CHARACTERS;
  });
});

/**
 * Whether a conversation is small enough to lay out ahead, as a neighbour: laying out a very long
 * thread or a very large message ahead costs more memory than the moment it saves when opened.
 * It counts what the conversation will show: every message in it, and the bodies of those that
 * open. It follows the conversation's data as it arrives, and counts as not small until it has.
 */
export function lightEnoughToPrepareAtom(row: ConversationSummary | null) {
  if (row === null) return alwaysReadyAtom;
  return lightnessFamily(
    JSON.stringify({ conversationId: row.conversationId, latest: row.latest }),
  );
}

export function conversationReadyAtom(row: ConversationSummary | null) {
  if (row === null) return alwaysReadyAtom;
  return readinessFamily(
    JSON.stringify({ conversationId: row.conversationId, latest: row.latest }),
  );
}
