import {
  LocalAccessError,
  LocalCaller,
  LocalHandle,
  MailboxId,
  MessageId,
  MessageKey,
  type AccountId,
  type Address,
  type ConversationId,
  type ConversationSummary,
  type ListScope,
  type LocalAddress,
  type LocalPlace,
  type LocalSnoozeStatus,
  type Mailbox,
  type MessageSummary,
  type SnoozeMark,
} from "@maildust/contracts";
import { MESSAGE_LINK_SCHEME, parseMessageLink } from "@maildust/shared/messageLinkFormat";
import { isValidAddress } from "@maildust/shared/replyDraft";
import { isHeldBack, saysItIsBack } from "@maildust/shared/threadStatus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as MailStore from "../store/MailStore.ts";
import { LocalHandles, conversationEntry, type HandleEntry } from "./LocalHandles.ts";

const TRASH: ListScope = { _tag: "place", role: "trash" };

function notFoundNext(what: string): string {
  if (what === "account") {
    return "Call overview without an accounts filter to see the accounts this connection may use.";
  }
  if (what === "mailbox") {
    return "Call overview (with mailboxes: all) to see the mailboxes this connection may use.";
  }
  return "List or search again for a current handle.";
}

export const notFound = (what: string) =>
  new LocalAccessError({
    code: "notFound",
    detail: `No such ${what}.`,
    next: notFoundNext(what),
  });

const HANDLE_PREFIX_HINT: Readonly<Record<HandleEntry["kind"], string>> = {
  conversation: "a conversation handle (c…)",
  message: "a message handle (m…)",
  mailbox: "a mailbox handle (b…)",
  attachment: "an attachment handle (a…)",
};

const HANDLE_TOOL_HINT: Readonly<Record<HandleEntry["kind"], string>> = {
  conversation: "Call conversations with it",
  message: "Call message with it",
  mailbox: "Pass it as mailbox to list, search or update",
  attachment: "Call attachment with it",
};

function withArticle(kind: HandleEntry["kind"]): string {
  return kind === "attachment" ? "an attachment" : `a ${kind}`;
}

function wrongHandleKind(
  actual: HandleEntry["kind"],
  expected: HandleEntry["kind"],
): LocalAccessError {
  return invalid(
    `That is ${withArticle(actual)} handle, not ${withArticle(expected)} handle.`,
    `${HANDLE_TOOL_HINT[actual]}, or pass ${HANDLE_PREFIX_HINT[expected]}.`,
  );
}

const refuseMismatchedHandle = Effect.fn("LocalAccess.refuseMismatchedHandle")(function* (
  entry: HandleEntry,
  expected: "mailbox" | "message" | "attachment" | "conversation",
  allowed: ReadonlySet<string>,
) {
  if ("accountId" in entry) {
    if (allowed.has(entry.accountId)) return yield* wrongHandleKind(entry.kind, expected);
    return yield* notFound(expected);
  }
  const visible = yield* matchingMessages(entry.conversationId, allowed, new Set(entry.keys));
  if (visible !== undefined) return yield* wrongHandleKind("conversation", expected);
  return yield* notFound(expected);
});

export const invalid = (detail: string, next: string) =>
  new LocalAccessError({ code: "invalid", detail, next });

export interface BatchFailure {
  readonly handle: string;
  readonly error: LocalAccessError;
}

/** Combines one or more resolution failures when every target in a batch failed. */
export function allFailedError(
  verb: string,
  failures: readonly [BatchFailure, ...Array<BatchFailure>],
): LocalAccessError {
  const [first] = failures;
  if (failures.length === 1) return first.error;
  let code: LocalAccessError["code"] = "failed";
  if (failures.every((entry) => entry.error.code === first.error.code)) {
    code = first.error.code;
  } else if (failures.some((entry) => entry.error.code === "invalid")) {
    code = "invalid";
  }
  const reasons = failures
    .map((entry) => `${entry.handle} (${entry.error.detail.replace(/\.$/, "")})`)
    .join("; ");
  return new LocalAccessError({
    code,
    detail: `None of the ${failures.length} conversations could be ${verb}: ${reasons}.`,
    next: first.error.next,
  });
}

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

const ISO_OFFSET_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/** A time from a caller, as milliseconds, or a refusal saying how to write it. */
export const timeInput = Effect.fn("LocalAccess.timeInput")(function* (
  name: string,
  value: string | undefined,
  options: { readonly requireOffset?: boolean } = {},
) {
  if (value === undefined) return undefined;
  if (options.requireOffset === true && !ISO_OFFSET_TIME.test(value.trim())) {
    return yield* invalid(
      `${name} needs an explicit time and timezone offset.`,
      "Give an ISO 8601 date, time and offset, such as 2026-12-04T09:00:00+04:00 or 2026-12-04T09:00:00Z.",
    );
  }
  const millis = Date.parse(value);
  if (!Number.isFinite(millis)) {
    return yield* invalid(
      `${name} is not a time.`,
      "Give an ISO 8601 date and time, such as 2026-12-04T09:00:00+04:00.",
    );
  }
  return millis;
});

const isLocalHandle = Schema.is(LocalHandle);

/**
 * Parses either a bare email address or `"Display Name <addr@example.com>"`.
 * Returns null if malformed or containing multiple addresses.
 */
export function parseAddressInput(
  raw: string,
): { readonly name: string | null; readonly address: string } | null {
  const trimmed = raw.trim();
  const angle = /^([^<>]*)<([^<>]+)>$/.exec(trimmed);
  if (angle !== null) {
    const rawName = (angle[1] ?? "")
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .trim();
    const address = (angle[2] ?? "").trim();
    if (!isValidAddress(address)) return null;
    return { name: rawName === "" ? null : rawName, address };
  }
  if (!isValidAddress(trimmed)) return null;
  return { name: null, address: trimmed };
}

/** Parses a list of caller-supplied recipient strings into `Address` records. */
export const parseAddressList = Effect.fn("LocalAccess.parseAddressList")(function* (
  list: ReadonlyArray<string> | undefined,
) {
  const parsed: Array<Address> = [];
  for (const entry of list ?? []) {
    const address = parseAddressInput(entry);
    if (address === null) {
      return yield* invalid(`${entry} is not an email address.`, "Fix the address.");
    }
    parsed.push(address);
  }
  return parsed;
});

/** Compact formatted address string (`"Name <addr>"` or `"addr"`). */
export function formatAddress(address: Address): LocalAddress {
  const name = address.name?.trim() ?? "";
  return name === "" ? address.address : `${name} <${address.address}>`;
}

/** Drops fractional seconds from an ISO 8601 timestamp with offset. */
export function wholeSeconds(iso: string): string {
  return iso.replace(/\.\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, "");
}

/** A time as ISO 8601 with the owner's offset, trimmed to whole seconds. */
export function ownerTime(iso: string): string {
  return wholeSeconds(
    DateTime.formatIsoOffset(DateTime.setZone(DateTime.makeUnsafe(iso), DateTime.zoneMakeLocal())),
  );
}

/** The snooze status shown on list rows and wait wakeups. */
export function snoozeStatusOf(mark: SnoozeMark | undefined): LocalSnoozeStatus | undefined {
  if (mark === undefined) return undefined;
  if (isHeldBack(mark._tag)) return `until ${ownerTime(mark.wakeAt)}`;
  if (saysItIsBack(mark._tag)) return `back since ${ownerTime(mark.wakeAt)}`;
  return undefined;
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
  if (entry === undefined) return yield* notFound("mailbox");
  if (entry.kind !== "mailbox") return yield* refuseMismatchedHandle(entry, "mailbox", allowed);
  if (!allowed.has(entry.accountId)) return yield* notFound("mailbox");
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
  if (fields === null) {
    const next =
      what === "message"
        ? "Pass a message handle returned by conversations, or a maildust-link://message?... URL copied from Maildust."
        : "Pass a conversation handle returned by list or search, or a maildust-link://message?... URL copied from Maildust.";
    return yield* invalid(`Invalid maildust-link URL "${link}".`, next);
  }
  if (!allowed.has(fields.accountId)) return yield* notFound(what);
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
  if (entry === undefined) return yield* notFound("message");
  if (entry.kind !== "message") return yield* refuseMismatchedHandle(entry, "message", allowed);
  if (!allowed.has(entry.accountId)) return yield* notFound("message");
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
  if (entry === undefined) return yield* notFound("attachment");
  if (entry.kind !== "attachment") {
    return yield* refuseMismatchedHandle(entry, "attachment", allowed);
  }
  if (!allowed.has(entry.accountId)) return yield* notFound("attachment");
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
  if (!isLocalHandle(handle)) {
    return yield* invalid(
      `Expected a conversation handle (c...) or maildust-link://message?... URL, got "${handle}".`,
      "Pass a conversation handle returned by list or search.",
    );
  }
  const entry = yield* handles.lookup(handle);
  if (entry === undefined) return yield* notFound("conversation");
  if (entry.kind !== "conversation") {
    return yield* refuseMismatchedHandle(entry, "conversation", allowed);
  }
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
