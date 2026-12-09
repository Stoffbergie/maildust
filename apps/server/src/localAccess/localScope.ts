import {
  LocalAccessError,
  LocalCaller,
  MailboxId,
  MessageId,
  MessageKey,
  type AccountId,
  type ConversationId,
  type ConversationSummary,
  type ListScope,
  type LocalPlace,
  type Mailbox,
  type MessageSummary,
} from "@maildust/contracts";
import { MESSAGE_LINK_SCHEME, parseMessageLink } from "@maildust/shared/messageLinkFormat";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as MailStore from "../store/MailStore.ts";
import { LocalHandles, conversationEntry } from "./LocalHandles.ts";

const TRASH: ListScope = { _tag: "place", role: "trash" };

export const notFound = (what: string) =>
  new LocalAccessError({
    code: "notFound",
    detail: `No such ${what}.`,
    next: "List or search again for a current handle.",
  });

export const invalid = (detail: string, next: string) =>
  new LocalAccessError({ code: "invalid", detail, next });

export const unauthorized = new LocalAccessError({
  code: "unauthorized",
  detail: "This connection's token is wrong or the connection was revoked.",
  next: "Ask the owner for a new connection in Maildust.",
});

/** The accounts the calling connection may use. */
export const allowedAccounts = Effect.gen(function* () {
  const caller = yield* LocalCaller;
  return new Set<string>(caller.accountIds);
});

/**
 * The account a call is narrowed to: the one asked for, refused like a missing one when the
 * connection may not use it, or the connection's only account.
 */
export const narrowedAccount = Effect.fn("LocalAccess.narrowedAccount")(function* (
  requested: AccountId | undefined,
) {
  const caller = yield* LocalCaller;
  if (requested !== undefined) {
    if (!caller.accountIds.includes(requested)) return yield* notFound("account");
    return requested;
  }
  if (caller.accountIds.length === 1) return caller.accountIds[0];
  return undefined;
});

/** A time from a caller, as milliseconds, or a refusal saying how to write it. */
export const timeInput = Effect.fn("LocalAccess.timeInput")(function* (
  name: string,
  value: string | undefined,
) {
  if (value === undefined) return undefined;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) {
    return yield* invalid(
      `${name} is not a time.`,
      "Give an ISO 8601 date and time, such as 2026-12-04T09:00:00+04:00.",
    );
  }
  return millis;
});

/** A time as ISO 8601 with the owner's offset. */
export function ownerTime(iso: string): string {
  return DateTime.formatIsoOffset(
    DateTime.setZone(DateTime.makeUnsafe(iso), DateTime.zoneMakeLocal()),
  );
}

export function placeScope(place: LocalPlace, accountId: AccountId | undefined): ListScope {
  const account = accountId === undefined ? {} : { accountId };
  switch (place) {
    case "inbox":
      if (accountId === undefined) return { _tag: "unifiedInbox" };
      return { _tag: "place", role: "inbox", accountId };
    case "settled":
      return { _tag: "place", role: "archive", ...account };
    case "flagged":
      return { _tag: "flagged", ...account };
    case "unread":
      return { _tag: "unread", ...account };
    case "snoozed":
      return { _tag: "snoozed", ...account };
    default:
      return { _tag: "place", role: place, ...account };
  }
}

/** Every resolution below refuses an item in an account the caller may not use as if it did not exist. */
export const resolveMailbox = Effect.fn("LocalAccess.resolveMailbox")(function* (handle: string) {
  const handles = yield* LocalHandles;
  const store = yield* MailStore.MailStore;
  const allowed = yield* allowedAccounts;
  const entry = yield* handles.lookup(handle);
  if (entry === undefined || entry.kind !== "mailbox" || !allowed.has(entry.accountId)) {
    return yield* notFound("mailbox");
  }
  const mailboxes = yield* store.listMailboxes;
  const mailbox = mailboxes.find((candidate) => candidate.id === entry.mailboxId);
  if (mailbox === undefined || !allowed.has(mailbox.accountId)) return yield* notFound("mailbox");
  return mailbox satisfies Mailbox;
});

const LINK_PREFIX = `${MESSAGE_LINK_SCHEME}://`;

const resolveMessageLink = Effect.fn("LocalAccess.resolveMessageLink")(function* (
  link: string,
  what: "message" | "conversation",
) {
  const store = yield* MailStore.MailStore;
  const allowed = yield* allowedAccounts;
  const fields = parseMessageLink(link);
  if (fields === null || !allowed.has(fields.accountId)) return yield* notFound(what);
  const [resolved] = yield* store.resolveMessages([
    {
      id: MessageId.make(fields.messageId),
      key: MessageKey.make(fields.key),
      mailboxId: MailboxId.make(fields.mailboxId),
    },
  ]);
  if (resolved !== undefined && Option.isSome(resolved)) {
    const found = resolved.value;
    if (found.accountId === fields.accountId) return found;
  }
  const copies = yield* store.findMessagesByKey(MessageKey.make(fields.key));
  const copy = copies.find((candidate) => candidate.accountId === fields.accountId);
  if (copy === undefined) return yield* notFound(what);
  return copy;
});

export const resolveMessage = Effect.fn("LocalAccess.resolveMessage")(function* (handle: string) {
  if (handle.startsWith(LINK_PREFIX)) return yield* resolveMessageLink(handle, "message");
  const handles = yield* LocalHandles;
  const store = yield* MailStore.MailStore;
  const allowed = yield* allowedAccounts;
  const entry = yield* handles.lookup(handle);
  if (entry === undefined || entry.kind !== "message" || !allowed.has(entry.accountId)) {
    return yield* notFound("message");
  }
  const copies = yield* store.findMessagesByKey(entry.key);
  const copy = copies.find((candidate) => candidate.accountId === entry.accountId);
  if (copy === undefined) return yield* notFound("message");
  return copy satisfies MessageSummary;
});

export const resolveAttachment = Effect.fn("LocalAccess.resolveAttachment")(function* (
  handle: string,
) {
  const handles = yield* LocalHandles;
  const store = yield* MailStore.MailStore;
  const allowed = yield* allowedAccounts;
  const entry = yield* handles.lookup(handle);
  if (entry === undefined || entry.kind !== "attachment" || !allowed.has(entry.accountId)) {
    return yield* notFound("attachment");
  }
  const copies = yield* store.findMessagesByKey(entry.key);
  const copy = copies.find((candidate) => candidate.accountId === entry.accountId);
  if (copy === undefined) return yield* notFound("attachment");
  return { message: copy satisfies MessageSummary, attachmentId: entry.attachmentId };
});

/**
 * A conversation's messages in allowed accounts, oldest first, when they still hold one of the
 * handle's keys: outside the trash first, then with the trash for a handle listed from there.
 */
const matchingMessages = Effect.fn("LocalAccess.matchingMessages")(function* (
  conversationId: ConversationId,
  allowed: ReadonlySet<string>,
  keys: ReadonlySet<string>,
) {
  const store = yield* MailStore.MailStore;
  for (const scope of [undefined, TRASH]) {
    const conversation = yield* store.getConversation(
      scope === undefined ? { conversationId } : { conversationId, scope },
    );
    const messages = conversation.messages.filter((message) => allowed.has(message.accountId));
    if (messages.some((message) => keys.has(message.key))) {
      return { messages, elsewhere: conversation.messages.length - messages.length };
    }
  }
  return undefined;
});

/**
 * The conversation a handle names now, with only its messages in allowed accounts, oldest first,
 * and how many of its messages are in accounts the caller may not use.
 * It must still hold one of the messages the handle was made from; after a move or resync the
 * conversations holding those messages are tried in turn.
 */
export const resolveConversation = Effect.fn("LocalAccess.resolveConversation")(function* (
  handle: string,
) {
  const handles = yield* LocalHandles;
  const store = yield* MailStore.MailStore;
  const allowed = yield* allowedAccounts;
  if (handle.startsWith(LINK_PREFIX)) {
    const summary = yield* resolveMessageLink(handle, "conversation");
    const found = yield* matchingMessages(summary.conversationId, allowed, new Set([summary.key]));
    if (found === undefined) return yield* notFound("conversation");
    const [remembered = ""] = yield* handles.remember([
      conversationEntry({
        conversationId: summary.conversationId,
        keys: found.messages.map((message) => message.key),
      }),
    ]);
    return { handle: remembered, conversationId: summary.conversationId, ...found };
  }
  const entry = yield* handles.lookup(handle);
  if (entry === undefined || entry.kind !== "conversation") return yield* notFound("conversation");
  const keys = new Set<string>(entry.keys);
  const found = yield* store.conversationIdsForKeys(entry.keys.map((key) => [key]));
  const candidates = new Set([entry.conversationId, ...found.flat()]);
  for (const conversationId of candidates) {
    const found = yield* matchingMessages(conversationId, allowed, keys);
    if (found !== undefined) return { handle, conversationId, ...found };
  }
  return yield* notFound("conversation");
});

/** The rows' handles, remembered so they resolve later. */
export const conversationHandles = Effect.fn("LocalAccess.conversationHandles")(function* (
  rows: ReadonlyArray<ConversationSummary>,
) {
  const handles = yield* LocalHandles;
  return yield* handles.remember(
    rows.map((row) =>
      conversationEntry({
        conversationId: row.conversationId,
        keys: row.members.map((member) => member.key),
      }),
    ),
  );
});
