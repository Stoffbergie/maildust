import {
  MailboxId,
  type ListScope,
  type MessageRef,
  type MessageSummary,
} from "@mailbridge/contracts";

const MAILBOX_PREFIX = "mailbox:";

/** A list scope as a string, so it fits in the URL and keys an atom family. */
export type ScopeKey = string;

export const UNIFIED_INBOX_KEY: ScopeKey = "inbox";
export const FLAGGED_KEY: ScopeKey = "flagged";
export const UNREAD_KEY: ScopeKey = "unread";

export function mailboxScopeKey(mailboxId: MailboxId): ScopeKey {
  return `${MAILBOX_PREFIX}${mailboxId}`;
}

export function mailboxIdFromScopeKey(key: ScopeKey): MailboxId | null {
  if (!key.startsWith(MAILBOX_PREFIX)) return null;
  return MailboxId.make(key.slice(MAILBOX_PREFIX.length));
}

export function scopeFromKey(key: ScopeKey): ListScope {
  const mailboxId = mailboxIdFromScopeKey(key);
  if (mailboxId !== null) return { _tag: "mailbox", mailboxId };
  if (key === FLAGGED_KEY) return { _tag: "flagged" };
  if (key === UNREAD_KEY) return { _tag: "unread" };
  return { _tag: "unifiedInbox" };
}

/**
 * What a message list shows: a scope, or a search inside a scope or across every mailbox.
 * As a string it keys the list's state.
 */
export type ListSource =
  | { readonly _tag: "scope"; readonly scopeKey: ScopeKey }
  | { readonly _tag: "search"; readonly query: string; readonly scopeKey: ScopeKey | null };

export type ListKey = string;

export function listKeyFor(source: ListSource): ListKey {
  if (source._tag === "scope") return `scope|${source.scopeKey}`;
  return `search|${source.scopeKey ?? "*"}|${source.query}`;
}

export function listSourceFromKey(key: ListKey): ListSource {
  const [kind, scopePart = UNIFIED_INBOX_KEY, ...queryParts] = key.split("|");
  if (kind === "search") {
    return {
      _tag: "search",
      scopeKey: scopePart === "*" ? null : scopePart,
      query: queryParts.join("|"),
    };
  }
  return { _tag: "scope", scopeKey: scopePart };
}

export type MessageRefKey = string;

export function refOf(message: MessageSummary): MessageRef {
  return { id: message.id, key: message.key, mailboxId: message.mailboxId };
}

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
