import { MAIL_METHODS, type MailChange, type MessageActionInput } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import * as MailClient from "../rpc/client";
import { mailRuntime } from "../rpc/runtime";
import { type MessageRefKey, type ScopeKey, messageRefFromKey, scopeFromKey } from "./scopes";

const FIRST_PAGE_SIZE = 100;
const RESUBSCRIBE = Schedule.spaced("1 second");

/** Counts how many mounted readers each key has, so change handling refreshes only what is on screen. */
function makeMountedKeys() {
  const counts = new Map<string, number>();
  return {
    retain(key: string): () => void {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return () => {
        const next = (counts.get(key) ?? 1) - 1;
        if (next <= 0) counts.delete(key);
        else counts.set(key, next);
      };
    },
    keys: () => [...counts.keys()],
  };
}

const mountedScopes = makeMountedKeys();
const mountedMessages = makeMountedKeys();

export const engineStatusAtom = mailRuntime.atom(
  Stream.unwrap(
    MailClient.MailClient.useSync((client) => client[MAIL_METHODS.engineSubscribeStatus]({})),
  ).pipe(Stream.retry(RESUBSCRIBE)),
);

export const accountsAtom = mailRuntime.atom(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.accountsList]({})),
);

export const mailboxesAtom = mailRuntime.atom(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.mailboxesList]({})),
);

export const messageListFamily = Atom.family((scopeKey: ScopeKey) =>
  mailRuntime.atom((get) => {
    get.addFinalizer(mountedScopes.retain(scopeKey));
    return MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.messagesList]({ scope: scopeFromKey(scopeKey), limit: FIRST_PAGE_SIZE }),
    );
  }),
);

export const messageDetailFamily = Atom.family((refKey: MessageRefKey) =>
  mailRuntime.atom((get) => {
    get.addFinalizer(mountedMessages.retain(refKey));
    return MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.messagesDetail]({ message: messageRefFromKey(refKey) }),
    );
  }),
);

function scopeIsAffected(scopeKey: ScopeKey, change: Extract<MailChange, { _tag: "changed" }>) {
  const scope = scopeFromKey(scopeKey);
  if (scope._tag !== "mailbox") return true;
  return change.mailboxIds.includes(scope.mailboxId);
}

function messageIsAffected(
  refKey: MessageRefKey,
  change: Extract<MailChange, { _tag: "changed" }>,
) {
  const ref = messageRefFromKey(refKey);
  return (
    change.messageKeys.includes(ref.key) ||
    change.messageIds.includes(ref.id) ||
    change.removedMessageIds.includes(ref.id)
  );
}

/**
 * Follows the server's change stream and refreshes the lists and messages that are mounted and
 * affected. Its value is the latest change, for status display. The shell must keep it mounted,
 * or nothing on screen follows changes.
 */
export const mailChangesAtom = mailRuntime.atom((get) =>
  Stream.unwrap(
    MailClient.MailClient.useSync((client) => client[MAIL_METHODS.changesSubscribe]({})),
  ).pipe(
    Stream.tap((change) =>
      Effect.sync(() => {
        if (change._tag === "synced") return;
        get.refresh(mailboxesAtom);
        if (change._tag === "changed" && change.accountsChanged) get.refresh(accountsAtom);
        for (const scopeKey of mountedScopes.keys()) {
          if (change._tag === "resync" || scopeIsAffected(scopeKey, change)) {
            get.refresh(messageListFamily(scopeKey));
          }
        }
        for (const refKey of mountedMessages.keys()) {
          if (change._tag === "resync" || messageIsAffected(refKey, change)) {
            get.refresh(messageDetailFamily(refKey));
          }
        }
      }),
    ),
    Stream.retry(RESUBSCRIBE),
  ),
);

export const actOnMessagesAtom = mailRuntime.fn((input: MessageActionInput) =>
  MailClient.MailClient.use((client) => client[MAIL_METHODS.messagesAct](input)),
);
