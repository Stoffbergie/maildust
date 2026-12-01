import {
  AccountId,
  MailboxId,
  type ConversationMember,
  type ConversationSummary,
  type ListScope,
  type MessageRef,
  type MessageSummary,
  type PlaceRole,
  type SearchFilters,
} from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

const MAILBOX_PREFIX = "mailbox:";
const ACCOUNT_SEPARATOR = "@";

/**
 * Where the list is: a place such as the Inbox, Flagged or Sent, across every account or in one
 * of them, or one mailbox. As a string it keys the list's state.
 */
export type ScopeKey = string;

export type PlaceKind = PlaceRole | "flagged" | "unread" | "snoozed";

export const PLACE_KINDS: ReadonlyArray<PlaceKind> = [
  "inbox",
  "snoozed",
  "flagged",
  "unread",
  "drafts",
  "sent",
  "archive",
  "trash",
  "junk",
];

export const PLACE_NAMES: Record<PlaceKind, string> = {
  inbox: "Inbox",
  snoozed: "Snoozed",
  flagged: "Flagged",
  unread: "Unread",
  drafts: "Drafts",
  sent: "Sent",
  archive: "Settled",
  trash: "Trash",
  junk: "Junk",
};

export type ScopeLocation =
  | { readonly _tag: "place"; readonly place: PlaceKind; readonly accountId: AccountId | null }
  | { readonly _tag: "mailbox"; readonly mailboxId: MailboxId };

/** The unified inbox: every account's Inbox in one list. The app opens on it. */
export const UNIFIED_INBOX_KEY: ScopeKey = "inbox";
export const FLAGGED_KEY: ScopeKey = "flagged";
export const UNREAD_KEY: ScopeKey = "unread";

/** The place and split the list shows. */
export const currentScopeAtom = Atom.make<ScopeKey>(UNIFIED_INBOX_KEY).pipe(Atom.keepAlive);

function isPlaceKind(value: string): value is PlaceKind {
  return (PLACE_KINDS as ReadonlyArray<string>).includes(value);
}

export function placeScopeKey(place: PlaceKind, accountId: AccountId | null): ScopeKey {
  return accountId === null ? place : `${place}${ACCOUNT_SEPARATOR}${accountId}`;
}

export function mailboxScopeKey(mailboxId: MailboxId): ScopeKey {
  return `${MAILBOX_PREFIX}${mailboxId}`;
}

export function locationOf(key: ScopeKey): ScopeLocation {
  if (key.startsWith(MAILBOX_PREFIX)) {
    return { _tag: "mailbox", mailboxId: MailboxId.make(key.slice(MAILBOX_PREFIX.length)) };
  }
  const separator = key.indexOf(ACCOUNT_SEPARATOR);
  const place = separator === -1 ? key : key.slice(0, separator);
  const account = separator === -1 ? "" : key.slice(separator + 1);
  return {
    _tag: "place",
    place: isPlaceKind(place) ? place : "inbox",
    accountId: account === "" ? null : AccountId.make(account),
  };
}

export function mailboxIdFromScopeKey(key: ScopeKey): MailboxId | null {
  const location = locationOf(key);
  return location._tag === "mailbox" ? location.mailboxId : null;
}

export function scopeFromKey(key: ScopeKey): ListScope {
  const location = locationOf(key);
  if (location._tag === "mailbox") return { _tag: "mailbox", mailboxId: location.mailboxId };
  const accountInput = location.accountId === null ? {} : { accountId: location.accountId };
  switch (location.place) {
    case "flagged":
      return { _tag: "flagged", ...accountInput };
    case "unread":
      return { _tag: "unread", ...accountInput };
    case "snoozed":
      return { _tag: "snoozed", ...accountInput };
    case "inbox":
      if (location.accountId === null) return { _tag: "unifiedInbox" };
      return { _tag: "place", role: "inbox", ...accountInput };
    default:
      return { _tag: "place", role: location.place, ...accountInput };
  }
}

/** The same place in another split: every account, or one of them. A mailbox has no splits. */
export function withAccount(key: ScopeKey, accountId: AccountId | null): ScopeKey {
  const location = locationOf(key);
  if (location._tag === "mailbox") return key;
  return placeScopeKey(location.place, accountId);
}

/**
 * What a list shows: a scope, or a search inside a scope or across every mailbox, narrowed by
 * filters the store applies. As a string it keys the list's state.
 */
export type ListSource =
  | { readonly _tag: "scope"; readonly scopeKey: ScopeKey }
  | {
      readonly _tag: "search";
      readonly query: string;
      readonly scopeKey: ScopeKey | null;
      readonly filters: SearchFilters;
    };

export type ListKey = string;

export function listKeyFor(source: ListSource): ListKey {
  if (source._tag === "scope") return `scope|${source.scopeKey}`;
  return `search|${JSON.stringify([source.scopeKey, source.filters, source.query])}`;
}

export function listSourceFromKey(key: ListKey): ListSource {
  if (key.startsWith("search|")) {
    const [scopeKey, filters, query] = JSON.parse(key.slice("search|".length)) as [
      ScopeKey | null,
      SearchFilters,
      string,
    ];
    return { _tag: "search", scopeKey, filters, query };
  }
  return { _tag: "scope", scopeKey: key.slice("scope|".length) };
}

export type MessageRefKey = string;

export function refOf(message: Pick<MessageSummary, "id" | "key" | "mailboxId">): MessageRef {
  return { id: message.id, key: message.key, mailboxId: message.mailboxId };
}

/**
 * A message's ref as seen from a list. In a Gmail label such as Inbox the message is stored in
 * All Mail; naming the label tells the server which label an action should take away.
 */
export function refInScope(message: MessageSummary, scopeKey: ScopeKey): MessageRef {
  const mailboxId = mailboxIdFromScopeKey(scopeKey);
  if (mailboxId !== null && message.labels.includes(mailboxId)) {
    return { id: message.id, key: message.key, mailboxId };
  }
  return refOf(message);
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

/** One message of a list row as a full summary, for actions: the row's latest, with its own state. */
export function memberSummary(
  row: ConversationSummary,
  member: ConversationMember,
): MessageSummary {
  if (member.id === row.latest.id) return row.latest;
  return {
    ...row.latest,
    id: member.id,
    key: member.key,
    mailboxId: member.mailboxId,
    labels: member.labels,
    isRead: member.isRead,
    isFlagged: member.isFlagged,
  };
}
