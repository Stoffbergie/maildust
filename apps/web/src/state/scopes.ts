import { MailboxId, type ListScope, type MessageRef } from "@mailbridge/contracts";

const MAILBOX_PREFIX = "mailbox:";

/** A list scope as a string, so it fits in the URL and keys an atom family. */
export type ScopeKey = string;

export const UNIFIED_INBOX_KEY: ScopeKey = "inbox";
export const FLAGGED_KEY: ScopeKey = "flagged";
export const UNREAD_KEY: ScopeKey = "unread";

export function mailboxScopeKey(mailboxId: MailboxId): ScopeKey {
  return `${MAILBOX_PREFIX}${mailboxId}`;
}

export function scopeFromKey(key: ScopeKey): ListScope {
  if (key.startsWith(MAILBOX_PREFIX)) {
    return { _tag: "mailbox", mailboxId: MailboxId.make(key.slice(MAILBOX_PREFIX.length)) };
  }
  if (key === FLAGGED_KEY) return { _tag: "flagged" };
  if (key === UNREAD_KEY) return { _tag: "unread" };
  return { _tag: "unifiedInbox" };
}

export type MessageRefKey = string;

export function messageRefKey(ref: MessageRef): MessageRefKey {
  return JSON.stringify([ref.id, ref.key, ref.mailboxId]);
}

export function messageRefFromKey(key: MessageRefKey): MessageRef {
  const [id, messageKey, mailboxId] = JSON.parse(key) as [
    MessageRef["id"],
    MessageRef["key"],
    MessageRef["mailboxId"],
  ];
  return { id, key: messageKey, mailboxId };
}
