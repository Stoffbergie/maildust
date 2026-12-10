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
  type LocalConversationInput,
  type LocalConversationsInput,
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
import { ownerTime, resolveAttachment, resolveConversation, resolveMessage } from "./localScope.ts";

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
  const whole = options.format === "html" ? (body.html ?? "") : mailText(body, options.quotes);
  const offset = Math.min(options.offset, whole.length);
  const text = whole.slice(offset, offset + options.maxChars);
  const end = offset + text.length;
  const content: LocalMailContent = {
    format: options.format,
    text,
    downloaded: body.isDownloaded,
    offset,
    totalChars: whole.length,
    truncated: end < whole.length,
  };
  if (!content.truncated) return content;
  const quotes = options.quotes ? ", quotes true" : "";
  const format = options.format === "html" ? ", format html" : "";
  return {
    ...content,
    readOn: `Call message with message ${handle}, offset ${end}${quotes}${format}.`,
  };
}

function inviteTime(value: string | null, allDay: boolean): string | null {
  if (value === null || allDay) return value;
  return ownerTime(value);
}

function insightsOf(detail: MessageDetail): LocalInsights {
  const insights: {
    -readonly [Key in keyof LocalInsights]: LocalInsights[Key];
  } = {};
  if (detail.unsubscribe !== undefined) {
    insights.unsubscribe = {
      unsubscribedAt:
        detail.unsubscribe.unsubscribedAt === null
          ? null
          : ownerTime(detail.unsubscribe.unsubscribedAt),
    };
  }
  if (detail.deadline !== undefined) insights.deadline = detail.deadline.dueOn;
  const invite = detail.invite;
  if (invite !== undefined) {
    insights.invite = {
      method: invite.method,
      status: invite.status,
      title: invite.title,
      start: inviteTime(invite.start, invite.allDay),
      end: inviteTime(invite.end, invite.allDay),
      allDay: invite.allDay,
      location: invite.location,
      meetingUrl: invite.meetingUrl,
      organizer: invite.organizer?.address ?? invite.organizer?.name ?? null,
    };
  }
  if (detail.parcels !== undefined && detail.parcels.length > 0) insights.parcels = detail.parcels;
  const code = detail.quickActions?.code;
  if (code !== undefined && code !== null) insights.code = code.value;
  const action = detail.quickActions?.action;
  if (action !== undefined && action !== null) insights.action = action;
  return insights;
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
    const message: LocalMessage = {
      handle,
      accountId: summary.accountId,
      subject: summary.subject,
      from: summary.from,
      to: detail.to,
      cc: detail.cc,
      at: ownerTime(summary.receivedAt),
      unread: !summary.isRead,
      flagged: summary.isFlagged,
      attachments: attachments.map((attachment, index): LocalAttachment => ({
        handle: attachmentHandles[index] ?? "",
        name: attachment.fileName,
        type: attachment.mimeType,
        size: attachment.size,
        downloaded: attachment.isDownloaded,
      })),
      insights: insightsOf(detail),
      content: contentOf(detail.body, handle, options),
    };
    if (!options.headers) return message;
    const mailboxes = yield* store.listMailboxes;
    const mailbox = mailboxes.find((candidate) => candidate.id === summary.mailboxId);
    return {
      ...message,
      headers: {
        sentAt: detail.sentAt === null ? null : ownerTime(detail.sentAt),
        replyTo: detail.replyTo,
        bcc: detail.bcc,
        mailbox: mailbox?.path.join("/") ?? "",
      },
    };
  });

  const conversation = Effect.fn("LocalAccess.conversation")(function* (
    input: LocalConversationInput,
  ) {
    const resolved = yield* services(resolveConversation(input.conversation));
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
    const messages = yield* Effect.forEach(capped, (message) => messageOf(message, options), {
      concurrency: 6,
    });
    return {
      handle: resolved.handle,
      subject: resolved.messages.at(-1)?.subject ?? "",
      messages,
      omitted: resolved.messages.length - capped.length,
    };
  });

  const conversations = Effect.fn("LocalAccess.conversations")(function* (
    input: LocalConversationsInput,
  ) {
    const results = yield* Effect.forEach(
      input.conversations,
      (target) =>
        conversation({
          conversation: target,
          ...(input.latestOnly === undefined ? {} : { latestOnly: input.latestOnly }),
          ...(input.unreadOnly === undefined ? {} : { unreadOnly: input.unreadOnly }),
          ...(input.quotes === undefined ? {} : { quotes: input.quotes }),
          ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }),
        }).pipe(
          Effect.map((found) => ({ _tag: "found" as const, conversation: found })),
          Effect.catchTag("LocalAccessError", (error) =>
            error.code === "notFound"
              ? Effect.succeed({ _tag: "missing" as const, target })
              : Effect.fail(error),
          ),
        ),
      { concurrency: 4 },
    );
    const found: Array<LocalConversation> = [];
    const missing: Array<string> = [];
    for (const result of results) {
      if (result._tag === "found") found.push(result.conversation);
      else missing.push(result.target);
    }
    return { conversations: found, missing };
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
      const correspondent = history.correspondents.find(
        (entry) => entry.address === person.address.toLowerCase(),
      );
      const best = correspondent?.identities.find((usage) => usage.accountId !== null);
      if (best === undefined || best.accountId === null) continue;
      people.push({
        name: person.name,
        address: person.address,
        ownAddress: best.address,
        accountId: best.accountId,
        sentCount: person.sentCount,
        receivedCount: person.receivedCount,
        lastSentAt: person.lastSentAt === null ? null : ownerTime(person.lastSentAt),
        lastReceivedAt: person.lastReceivedAt === null ? null : ownerTime(person.lastReceivedAt),
      });
    }
    return { people: people.slice(0, input.limit ?? DEFAULT_PEOPLE) };
  });

  return { conversation, conversations, message, attachment, people };
}).pipe(Effect.provide(NodeServices.layer));
