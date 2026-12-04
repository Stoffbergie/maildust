import {
  LocalCaller,
  MAX_DRAFT_ATTACHMENT_BYTES,
  type Account,
  type DraftAttachment,
  type LocalDraft,
  type LocalDraftAnswering,
  type LocalDraftInput,
  type MessageSummary,
} from "@maildust/contracts";
import { mimeTypeFor } from "@maildust/shared/mimeTypes";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as MailStore from "../store/MailStore.ts";
import { LocalDrafts } from "./LocalDrafts.ts";
import { LocalHandles } from "./LocalHandles.ts";
import {
  allowedAccounts,
  invalid,
  placeScope,
  resolveConversation,
  resolveMessage,
} from "./localScope.ts";

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Drafts for the owner to check and send in the app: nothing here sends. */
export const makeLocalDrafting = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const handles = yield* LocalHandles;
  const drafts = yield* LocalDrafts;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(LocalHandles, handles),
      Effect.provideService(MailStore.MailStore, store),
    );

  const attachmentsFrom = Effect.fn("LocalAccess.draftAttachments")(function* (
    filePaths: ReadonlyArray<string>,
  ) {
    const attachments: Array<DraftAttachment> = [];
    let total = 0;
    for (const filePath of filePaths) {
      if (!path.isAbsolute(filePath)) {
        return yield* invalid(
          `The attachment path ${filePath} is not absolute.`,
          "Give the full path of each file.",
        );
      }
      const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
      if (info._tag === "None" || info.value.type !== "File") {
        return yield* invalid(`There is no file at ${filePath}.`, "Check each path names a file.");
      }
      total += Number(info.value.size);
      if (total > MAX_DRAFT_ATTACHMENT_BYTES) {
        return yield* invalid(
          "The attachments together are larger than Mail takes in one message, 20 MB.",
          "Attach fewer or smaller files.",
        );
      }
      const data = yield* fileSystem
        .readFile(filePath)
        .pipe(
          Effect.catch(() =>
            invalid(`The file at ${filePath} could not be read.`, "Check it can be opened."),
          ),
        );
      const fileName = path.basename(filePath);
      attachments.push({ fileName, mimeType: mimeTypeFor(fileName), data });
    }
    return attachments;
  });

  /** The conversation's messages in allowed accounts, oldest first, and the message answered. */
  const answeredMessage = Effect.fn("LocalAccess.answeredMessage")(function* (
    input: LocalDraftInput,
  ) {
    if (input.message !== undefined && input.conversation !== undefined) {
      return yield* invalid(
        "Give a conversation or a message to answer, not both.",
        "Pass one of conversation or message.",
      );
    }
    if (input.conversation !== undefined) {
      const conversation = yield* services(resolveConversation(input.conversation));
      const message = conversation.messages.at(-1);
      if (message === undefined)
        return yield* invalid("That conversation is empty.", "List again.");
      return { message, messages: conversation.messages, elsewhere: conversation.elsewhere };
    }
    if (input.message !== undefined) {
      const message = yield* services(resolveMessage(input.message));
      const allowed = yield* services(allowedAccounts);
      const conversation = yield* store.getConversation({ conversationId: message.conversationId });
      const messages = conversation.messages.filter((candidate) =>
        allowed.has(candidate.accountId),
      );
      return { message, messages, elsewhere: conversation.messages.length - messages.length };
    }
    return yield* invalid(
      "A reply or forward needs the conversation or message it answers.",
      "Pass conversation or message.",
    );
  });

  /**
   * What the app's reply starts from. Sending it settles the conversation's inbox mail as the
   * app's own reply does, unless the conversation also holds mail in other accounts.
   */
  const answeringFor = Effect.fn("LocalAccess.answeringFor")(function* (input: LocalDraftInput) {
    const { message, messages, elsewhere } = yield* answeredMessage(input);
    const detail = yield* store.getMessageDetail({
      id: message.id,
      key: message.key,
      mailboxId: message.mailboxId,
    });
    const mailboxes = yield* store.listMailboxes;
    const inboxes = new Set(
      mailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
    );
    const inInbox = (candidate: MessageSummary) =>
      inboxes.has(candidate.mailboxId) || candidate.labels.some((label) => inboxes.has(label));
    const inbox = elsewhere === 0 ? messages.filter(inInbox) : [];
    const rows =
      inbox.length === 0
        ? []
        : yield* store.conversationsByIds(placeScope("inbox", undefined), [message.conversationId]);
    const answering: LocalDraftAnswering = {
      detail,
      row: rows[0] ?? null,
      inboxAtReply: inbox.map((candidate) => candidate.key),
    };
    return answering;
  });

  /** Who a new message is from: the address asked for, or the app's choice when it may be any. */
  const senderFor = Effect.fn("LocalAccess.draftSender")(function* (from: string | undefined) {
    const caller = yield* LocalCaller;
    const accounts = yield* store.listAccounts;
    const allowed = accounts.filter((account) => caller.accountIds.includes(account.id));
    const senderIn = (account: Account, address: string) => ({
      accountId: account.id,
      fromAddress: address,
    });
    if (from !== undefined) {
      for (const account of allowed) {
        const identity = account.identities.find((candidate) =>
          sameAddress(candidate.address, from),
        );
        if (identity !== undefined) return senderIn(account, identity.address);
      }
      return yield* invalid(
        "That from address is not one this connection may write from.",
        "Use one of the addresses overview lists.",
      );
    }
    if (allowed.length === accounts.length) return null;
    for (const account of allowed) {
      const identity = account.identities[0];
      if (identity !== undefined) return senderIn(account, identity.address);
    }
    return yield* invalid(
      "This connection may not use an account with a sending address.",
      "Ask the owner to allow an account for this connection.",
    );
  });

  const draft = Effect.fn("LocalAccess.draft")(function* (input: LocalDraftInput) {
    const isNew = input.kind === "new";
    if (isNew && (input.conversation !== undefined || input.message !== undefined)) {
      return yield* invalid(
        "A new message answers nothing.",
        "Use reply, replyAll or forward to answer a conversation.",
      );
    }
    if (!isNew && input.from !== undefined) {
      return yield* invalid(
        "A reply or forward goes from the address the message was sent to.",
        "Leave from out.",
      );
    }
    if (!isNew && input.subject !== undefined) {
      return yield* invalid(
        "A reply or forward keeps the conversation's subject.",
        "Leave subject out.",
      );
    }
    const answering = isNew ? null : yield* answeringFor(input);
    const sender = isNew ? yield* senderFor(input.from) : null;
    const attachments = yield* attachmentsFrom(input.attachments ?? []);
    const addresses = (list: ReadonlyArray<string> | undefined) =>
      (list ?? []).map((address) => ({ name: null, address }));
    const outcome = yield* drafts.open({
      kind: input.kind,
      answering,
      sender,
      to: addresses(input.to),
      cc: addresses(input.cc),
      bcc: addresses(input.bcc),
      subject: input.subject ?? "",
      body: input.body ?? "",
      attachments,
    });
    const result: LocalDraft =
      outcome === "opened"
        ? {
            outcome,
            detail:
              "The draft is open in Maildust for the owner to check and send. Nothing was sent.",
          }
        : {
            outcome,
            detail:
              "The owner is already writing a reply in this conversation, so Maildust showed theirs and added nothing.",
          };
    return result;
  });

  return { draft };
});
