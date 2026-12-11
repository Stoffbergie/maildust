// @effect-diagnostics globalDate:off -- The list's subject cleaning takes the arrival day as a plain Date.
import type {
  Account,
  BlockedSenders,
  ConversationId,
  Mailbox,
  MailboxId,
  MessageKey,
  MessageSummary,
} from "@maildust/contracts";
import { headerDisplayText } from "@maildust/shared/encodedWords";
import { rowSubject } from "@maildust/shared/rowSubject";
import { isAutomatedMessage } from "@maildust/shared/senderKind";

import { createMessageLink } from "@maildust/shared/messageLinkFormat";
import type { MailNotification } from "./notifier.ts";

/** Mail received longer ago than this when it first shows up came in late: a backlog. */
export const LATE_AFTER_MILLIS = 10 * 60_000;
/** Every notification about several emails is named with this and a number. */
export const SUMMARY_ID_PREFIX = "mailbridge-new-mail-";
const NAMED_IN_SUMMARY = 2;
const UNKNOWN_SENDER = "Unknown sender";

/** What the rules need to know about the mailbox besides the inbox itself. */
export interface MailboxContext {
  /** Every address the owner sends from, in lower case. */
  readonly ownAddresses: ReadonlySet<string>;
  /** Junk and Trash mailboxes, which never notify, even as a label beside the inbox. */
  readonly quietMailboxIds: ReadonlySet<MailboxId>;
  /** Senders the owner blocked, in lower case, which never notify. */
  readonly blockedAddresses: ReadonlySet<string>;
  /** When true, automated and bulk senders stay quiet instead of posting notifications. */
  readonly peopleOnly?: boolean;
}

export function mailboxContextOf(
  accounts: ReadonlyArray<Account>,
  mailboxes: ReadonlyArray<Mailbox>,
  blocked: BlockedSenders,
  peopleOnly = false,
): MailboxContext {
  const ownAddresses = new Set<string>();
  for (const account of accounts) {
    for (const identity of account.identities) ownAddresses.add(identity.address.toLowerCase());
  }
  const quietMailboxIds = new Set<MailboxId>();
  for (const mailbox of mailboxes) {
    if (mailbox.role === "junk" || mailbox.role === "trash") quietMailboxIds.add(mailbox.id);
  }
  const blockedAddresses = new Set(blocked.senders.map((sender) => sender.address.toLowerCase()));
  return { ownAddresses, quietMailboxIds, blockedAddresses, peopleOnly };
}

function isInQuietMailbox(message: MessageSummary, context: MailboxContext): boolean {
  if (context.quietMailboxIds.has(message.mailboxId)) return true;
  return message.labels.some((label) => context.quietMailboxIds.has(label));
}

/**
 * Whether a message in the inbox, first seen now, earns a notification: unread, from someone
 * else who is not blocked, and not in Junk or Trash.
 */
export function deservesNotice(message: MessageSummary, context: MailboxContext): boolean {
  if (message.isRead) return false;
  const sender = message.from.address.toLowerCase();
  if (context.ownAddresses.has(sender)) return false;
  if (context.blockedAddresses.has(sender)) return false;
  if (context.peopleOnly === true && isAutomatedMessage(message)) return false;
  return !isInQuietMailbox(message, context);
}

export function isLate(message: MessageSummary, nowMillis: number): boolean {
  const receivedAt = Date.parse(message.receivedAt);
  if (Number.isNaN(receivedAt)) return false;
  return nowMillis - receivedAt > LATE_AFTER_MILLIS;
}

export interface Arrivals {
  readonly fresh: ReadonlyArray<MessageSummary>;
  readonly late: ReadonlyArray<MessageSummary>;
}

/**
 * The inbox messages not seen before that deserve a notification, split into fresh and late. A
 * message older than the floor of the previous full read only came into view because others left.
 * Every message read is marked seen, whether it earns a notification or not, and so is new mail
 * in the conversation that is open in front, which the owner is already looking at.
 */
export function takeArrivals(options: {
  readonly inbox: ReadonlyArray<MessageSummary>;
  readonly seen: Set<MessageKey>;
  readonly context: MailboxContext;
  /** Mail received at or before this was below the previous read and only came into view. */
  readonly floorMillis: number;
  readonly wasNotified: (key: MessageKey) => boolean;
  readonly isInFront: (conversationId: ConversationId) => boolean;
  readonly nowMillis: number;
}): Arrivals {
  const fresh: Array<MessageSummary> = [];
  const late: Array<MessageSummary> = [];
  for (const message of options.inbox) {
    if (options.seen.has(message.key)) continue;
    options.seen.add(message.key);
    if (Date.parse(message.receivedAt) <= options.floorMillis) continue;
    if (!deservesNotice(message, options.context)) continue;
    if (options.wasNotified(message.key)) continue;
    if (options.isInFront(message.conversationId)) continue;
    if (isLate(message, options.nowMillis)) late.push(message);
    else fresh.push(message);
  }
  return { fresh, late };
}

function senderName(message: MessageSummary): string {
  if (message.fromDisplay !== undefined && message.fromDisplay !== "") return message.fromDisplay;
  const name = message.from.name === null ? "" : headerDisplayText(message.from.name);
  if (name !== "") return name;
  if (message.from.address.includes("@")) return message.from.address;
  return UNKNOWN_SENDER;
}

function subjectOf(message: MessageSummary): string | null {
  const subject = headerDisplayText(message.subject);
  if (subject === "") return null;
  const senderNames: Array<string> = [];
  if (message.fromDisplay !== undefined) senderNames.push(message.fromDisplay);
  if (message.from.name !== null) senderNames.push(headerDisplayText(message.from.name));
  const cleaned = rowSubject(subject, {
    senderNames,
    senderAddress: message.from.address,
    messageCount: 1,
    receivedAt: new Date(message.receivedAt),
  });
  return cleaned === "" ? null : cleaned;
}

/** One email: who it is from, its subject and its first words, as the list shows them. */
export function messageNotification(message: MessageSummary): MailNotification {
  const link = {
    accountId: message.accountId,
    message: { id: message.id, key: message.key, mailboxId: message.mailboxId },
  };
  return {
    id: createMessageLink({
      accountId: link.accountId,
      key: link.message.key,
      mailboxId: link.message.mailboxId,
      messageId: link.message.id,
    }),
    title: senderName(message),
    subtitle: subjectOf(message),
    body: message.snippet,
    threadId: message.conversationId,
    target: { _tag: "message", link },
  };
}

function sendersLine(messages: ReadonlyArray<MessageSummary>): string {
  const names: Array<string> = [];
  for (const message of messages) {
    const name = senderName(message);
    if (!names.includes(name)) names.push(name);
  }
  if (names.length === 1) return `From ${names[0]}`;
  if (names.length <= NAMED_IN_SUMMARY + 1) {
    return `From ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  }
  const others = names.length - NAMED_IN_SUMMARY;
  return `From ${names.slice(0, NAMED_IN_SUMMARY).join(", ")} and ${others} others`;
}

/** Several emails at once: how many, and who from. Clicking it opens the inbox. */
export function summaryNotification(
  messages: ReadonlyArray<MessageSummary>,
  id: string,
): MailNotification {
  return {
    id,
    title: `${messages.length} new emails`,
    subtitle: null,
    body: sendersLine(messages),
    threadId: null,
    target: { _tag: "inbox" },
  };
}
