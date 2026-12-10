import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  LOCAL_CONVERSATION_CHARS,
  LocalCaller,
  LOCAL_MAX_CONVERSATION_MESSAGES,
  LOCAL_MESSAGE_CHARS,
  LocalAccessError,
  MAX_PEOPLE_RESULTS,
  type LocalAttachment,
  type LocalConversation,
  type LocalConversationsInput,
  type LocalFailure,
  type LocalInsights,
  type LocalMailContent,
  type LocalMessage,
  type LocalMessageInput,
  type LocalPeopleInput,
  type LocalPerson,
  type MessageBody,
  type MessageDetail,
  type MessageSummary,
} from "@maildust/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as IdentityHistory from "../identity/IdentityHistory.ts";
import { makeDetailWithInsights } from "../insights/detailWithInsights.ts";
import * as MailStore from "../store/MailStore.ts";
import { LocalHandles, attachmentEntry, messageEntry } from "./LocalHandles.ts";
import { mailText } from "./mailText.ts";
import {
  allFailedError,
  formatAddress,
  invalid,
  ownerTime,
  parseAddressInput,
  resolveAttachment,
  resolveConversation,
  resolveMessage,
} from "./localScope.ts";

const MAX_ATTACHMENTS = 50;
const DEFAULT_PEOPLE = 10;
const OWNER_ONLY_FILE = 0o600;
const OWNER_ONLY_DIRECTORY = 0o700;

interface ReadOptions {
  readonly quotes: boolean;
  readonly format: "text" | "html";
  readonly offset: number;
  readonly maxChars: number;
  readonly headers: boolean;
}

function contentOf(body: MessageBody, handle: string, options: ReadOptions): LocalMailContent {
  const hasHtml = body.html !== null && body.html.trim() !== "";
  const isHtml = options.format === "html" && hasHtml;
  const whole = isHtml ? (body.html ?? "") : mailText(body, options.quotes);
  const clampedOffset = Math.min(options.offset, whole.length);
  const text = whole.slice(clampedOffset, clampedOffset + options.maxChars);
  const end = clampedOffset + text.length;
  const truncated = end < whole.length;
  const quotes = options.quotes ? ", quotes true" : "";
  const format = isHtml ? ", format html" : "";
  return {
    text,
    ...(isHtml ? { format: "html" as const } : {}),
    ...(body.isDownloaded ? {} : { downloaded: false as const }),
    ...(options.offset === 0 ? {} : { offset: options.offset }),
    ...(truncated || options.offset > 0 ? { totalChars: whole.length } : {}),
    ...(truncated
      ? {
          truncated: true as const,
          readOn: `Continue with message ${handle}, offset ${end}${quotes}${format}.`,
        }
      : {}),
  };
}

function inviteTime(value: string | null, allDay: boolean): string | null {
  if (value === null || allDay) return value;
  return ownerTime(value);
}

function invitePersonText(person: {
  readonly name: string | null;
  readonly address: string | null;
  readonly isOwner: boolean;
}): string {
  const name = person.name?.trim() ?? "";
  const address = person.address?.trim() ?? "";
  let label = name;
  if (name !== "" && address !== "") {
    label = `${name} <${address}>`;
  } else if (address !== "") {
    label = address;
  }
  return person.isOwner ? `[you] ${label}` : label;
}

function insightsOf(detail: MessageDetail): LocalInsights | undefined {
  const insights: {
    -readonly [Key in keyof LocalInsights]: LocalInsights[Key];
  } = {};
  if (detail.unsubscribe !== undefined) {
    insights.unsubscribe =
      detail.unsubscribe.unsubscribedAt === null
        ? "available"
        : ownerTime(detail.unsubscribe.unsubscribedAt);
  }
  if (detail.deadline !== undefined) insights.deadline = detail.deadline.dueOn;
  const invite = detail.invite;
  if (invite !== undefined) {
    const start = inviteTime(invite.start, invite.allDay);
    const end = inviteTime(invite.end, invite.allDay);
    const organizer = invite.organizer === null ? null : invitePersonText(invite.organizer);
    const attendees = invite.attendees.map(
      (attendee) => `${invitePersonText(attendee)} (${attendee.response})`,
    );
    insights.invite = {
      method: invite.method,
      ...(invite.status === null ? {} : { status: invite.status }),
      title: invite.title,
      ...(start === null ? {} : { start }),
      ...(end === null ? {} : { end }),
      ...(invite.allDay ? { allDay: true as const } : {}),
      ...(invite.location === null ? {} : { location: invite.location }),
      ...(invite.meetingUrl === null ? {} : { meetingUrl: invite.meetingUrl }),
      ...(organizer === null || organizer === "" ? {} : { organizer }),
      ...(attendees.length === 0 ? {} : { attendees }),
      ...(invite.moreAttendees === 0 ? {} : { moreAttendees: invite.moreAttendees }),
      ...(invite.repeat === null ? {} : { repeat: invite.repeat }),
    };
  }
  if (detail.parcels !== undefined && detail.parcels.length > 0) insights.parcels = detail.parcels;
  const code = detail.quickActions?.code;
  if (code !== undefined && code !== null) insights.code = code.value;
  const action = detail.quickActions?.action;
  if (action !== undefined && action !== null) insights.action = action;
  return Object.keys(insights).length === 0 ? undefined : insights;
}

function shownAttachments(detail: MessageDetail) {
  return detail.attachments.slice(0, MAX_ATTACHMENTS);
}

function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\u0000-\u001f/\\:]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned === "" ? "attachment" : cleaned.slice(0, 200);
}

/** Reading for local connections: conversations, messages, attachments and people. */
export const makeLocalReading = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const handles = yield* LocalHandles;
  const identities = yield* IdentityHistory.IdentityHistory;
  const detailWithInsights = yield* makeDetailWithInsights;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const cacheRoot = yield* Config.String("MAILDUST_CACHE_DIRECTORY").pipe(
    Config.withDefault(`${home}/Library/Caches/Maildust`),
  );
  const attachmentRoot = `${cacheRoot}/local-attachments`;
  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(LocalHandles, handles),
      Effect.provideService(MailStore.MailStore, store),
    );

  const messageOf = Effect.fn("LocalAccess.messageOf")(function* (
    summary: MessageSummary,
    options: ReadOptions,
    threadContext?: { readonly subject: string; readonly accountId: string | undefined },
  ) {
    const detail = yield* detailWithInsights({
      id: summary.id,
      key: summary.key,
      mailboxId: summary.mailboxId,
    });
    const attachments = shownAttachments(detail);
    const [handle = "", ...attachmentHandles] = yield* handles.remember([
      messageEntry(summary),
      ...attachments.map((attachment) =>
        attachmentEntry({
          accountId: summary.accountId,
          key: summary.key,
          attachmentId: attachment.id,
        }),
      ),
    ]);
    const insights = insightsOf(detail);
    const to = detail.to.map(formatAddress);
    const message: LocalMessage = {
      handle,
      ...(threadContext?.accountId === summary.accountId ? {} : { accountId: summary.accountId }),
      ...(threadContext !== undefined && summary.subject === threadContext.subject
        ? {}
        : { subject: summary.subject }),
      from: formatAddress(summary.from),
      ...(to.length === 0 ? {} : { to }),
      ...(detail.cc.length === 0 ? {} : { cc: detail.cc.map(formatAddress) }),
      at: ownerTime(summary.receivedAt),
      ...(!summary.isRead ? { unread: true as const } : {}),
      ...(summary.isFlagged ? { flagged: true as const } : {}),
      ...(attachments.length === 0
        ? {}
        : {
            attachments: attachments.map((attachment, index): LocalAttachment => ({
              handle: attachmentHandles[index] ?? "",
              name: attachment.fileName,
              type: attachment.mimeType,
              size: attachment.size,
              ...(attachment.isDownloaded ? {} : { downloaded: false as const }),
            })),
          }),
      ...(insights === undefined ? {} : { insights }),
      content: contentOf(detail.body, handle, options),
    };
    if (!options.headers) return message;
    const mailboxes = yield* store.listMailboxes;
    const mailbox = mailboxes.find((candidate) => candidate.id === summary.mailboxId);
    return {
      ...message,
      headers: {
        ...(detail.sentAt === null ? {} : { sentAt: ownerTime(detail.sentAt) }),
        ...(detail.replyTo.length === 0 ? {} : { replyTo: detail.replyTo.map(formatAddress) }),
        ...(detail.bcc.length === 0 ? {} : { bcc: detail.bcc.map(formatAddress) }),
        mailbox: mailbox?.path.join("/") ?? "",
      },
    };
  });

  const readConversation = Effect.fn("LocalAccess.conversation")(function* (
    target: string,
    input: Omit<LocalConversationsInput, "conversations">,
  ) {
    const resolved = yield* services(resolveConversation(target));
    const unread = input.unreadOnly === true;
    const chosen = resolved.messages.filter((message) => !unread || !message.isRead);
    const latest = input.latestOnly === true ? chosen.slice(-1) : chosen;
    const capped = latest.slice(-LOCAL_MAX_CONVERSATION_MESSAGES);
    const options: ReadOptions = {
      quotes: input.quotes === true,
      format: "text",
      offset: 0,
      maxChars: input.maxChars ?? LOCAL_CONVERSATION_CHARS,
      headers: false,
    };
    const newest = resolved.messages.at(-1);
    const subject = newest?.subject ?? "";
    const accountId = newest?.accountId;
    const messages = yield* Effect.forEach(
      capped,
      (message) => messageOf(message, options, { subject, accountId }),
      { concurrency: 6 },
    );
    const omitted = resolved.messages.length - capped.length;
    return {
      handle: resolved.handle,
      ...(accountId === undefined ? {} : { accountId }),
      subject,
      messages,
      ...(omitted === 0 ? {} : { omitted }),
    };
  });

  const conversations = Effect.fn("LocalAccess.conversations")(function* (
    input: LocalConversationsInput,
  ) {
    const targets = [...new Set(input.conversations)];
    const results = yield* Effect.forEach(
      targets,
      (target) =>
        readConversation(target, input).pipe(
          Effect.map((found) => ({ _tag: "found" as const, conversation: found })),
          Effect.catchTag("LocalAccessError", (error) =>
            error.code === "notFound" || error.code === "invalid"
              ? Effect.succeed({ _tag: "failed" as const, target, error })
              : Effect.fail(error),
          ),
        ),
      { concurrency: 4 },
    );
    const found: Array<LocalConversation> = [];
    const failed: Array<LocalFailure> = [];
    const failedErrors: Array<{ readonly handle: string; readonly error: LocalAccessError }> = [];
    for (const result of results) {
      if (result._tag === "found") {
        found.push(result.conversation);
      } else {
        failedErrors.push({ handle: result.target, error: result.error });
        failed.push({ handle: result.target, reason: result.error.detail });
      }
    }
    const [firstFailure, ...restFailures] = failedErrors;
    if (found.length === 0 && firstFailure !== undefined) {
      return yield* allFailedError("read", [firstFailure, ...restFailures]);
    }
    return { conversations: found, ...(failed.length === 0 ? {} : { failed }) };
  });

  const message = Effect.fn("LocalAccess.message")(function* (input: LocalMessageInput) {
    const summary = yield* services(resolveMessage(input.message));
    return yield* messageOf(summary, {
      quotes: input.quotes === true,
      format: input.format ?? "text",
      offset: input.offset ?? 0,
      maxChars: input.maxChars ?? LOCAL_MESSAGE_CHARS,
      headers: input.headers === true,
    });
  });

  const attachment = Effect.fn("LocalAccess.attachment")(function* (handle: string) {
    const found = yield* services(resolveAttachment(handle));
    const content = yield* store.getAttachment(
      { id: found.message.id, key: found.message.key, mailboxId: found.message.mailboxId },
      found.attachmentId,
    );
    const directory = `${attachmentRoot}/${handle}`;
    const path = `${directory}/${safeFileName(content.fileName)}`;
    yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(directory, { recursive: true, mode: OWNER_ONLY_DIRECTORY });
      yield* fileSystem.chmod(attachmentRoot, OWNER_ONLY_DIRECTORY);
      yield* fileSystem.chmod(directory, OWNER_ONLY_DIRECTORY);
      yield* fileSystem.writeFile(path, content.data, { mode: OWNER_ONLY_FILE });
      yield* fileSystem.chmod(path, OWNER_ONLY_FILE);
    }).pipe(
      Effect.mapError(
        () =>
          new LocalAccessError({
            code: "failed",
            detail: "The attachment could not be saved.",
            next: "Try again; if it keeps failing, ask the owner to check the disk.",
          }),
      ),
    );
    return {
      name: content.fileName,
      type: content.mimeType,
      size: content.data.byteLength,
      path,
    };
  });

  /**
   * People across the owner's mail. The store counts exchanges and learns names over every
   * account together, so only a connection that may use every account can ask.
   */
  const people = Effect.fn("LocalAccess.people")(function* (input: LocalPeopleInput) {
    if (input.query.trim() === "") {
      return yield* invalid(
        "People query cannot be blank.",
        "Pass part of a name, email address, or domain.",
      );
    }
    const caller = yield* LocalCaller;
    const accounts = yield* store.listAccounts;
    const everyAccount = accounts.every((account) => caller.accountIds.includes(account.id));
    if (!everyAccount) {
      return yield* new LocalAccessError({
        code: "notPermitted",
        detail:
          "Finding people looks across every account, and this connection may not use them all.",
        next: "Search mail with the person's name as the query instead, or ask the owner to allow every account.",
      });
    }
    const found = yield* identities.searchPeople({ query: input.query, limit: MAX_PEOPLE_RESULTS });
    if (found.people.length === 0) return { people: [] };
    const history = yield* identities.history({
      addresses: found.people.map((person) => person.address),
    });
    const people: Array<LocalPerson> = [];
    for (const person of found.people) {
      if (parseAddressInput(person.address) === null) continue;
      const correspondent = history.correspondents.find(
        (entry) => entry.address === person.address.toLowerCase(),
      );
      const best = correspondent?.identities.find((usage) => usage.accountId !== null);
      if (best === undefined || best.accountId === null) continue;
      people.push({
        person: formatAddress({ name: person.name, address: person.address }),
        ownAddress: best.address,
        accountId: best.accountId,
        ...(person.sentCount === 0 ? {} : { sent: person.sentCount }),
        ...(person.receivedCount === 0 ? {} : { received: person.receivedCount }),
        ...(person.lastSentAt === null ? {} : { lastSentAt: ownerTime(person.lastSentAt) }),
        ...(person.lastReceivedAt === null
          ? {}
          : { lastReceivedAt: ownerTime(person.lastReceivedAt) }),
      });
    }
    return { people: people.slice(0, input.limit ?? DEFAULT_PEOPLE) };
  });

  return { conversations, message, attachment, people };
}).pipe(Effect.provide(NodeServices.layer));
