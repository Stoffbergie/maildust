import {
  LocalCaller,
  MAX_DRAFT_ATTACHMENT_BYTES,
  type Account,
  type DraftAttachment,
  type LocalDraftInput,
} from "@maildust/contracts";
import { mimeTypeFor } from "@maildust/shared/mimeTypes";
import { sameAddress } from "@maildust/shared/replyDraft";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as MailStore from "../store/MailStore.ts";
import { LocalHandles } from "./LocalHandles.ts";
import {
  allowedAccounts,
  invalid,
  parseAddressInput,
  resolveConversation,
  resolveMessage,
} from "./localScope.ts";

/** What drafting and sending share: reading attachment files, the message answered, the sender. */
export const makeLocalComposing = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const handles = yield* LocalHandles;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(LocalHandles, handles),
      Effect.provideService(MailStore.MailStore, store),
    );

  /** Refuses fields that do not fit the kind: a new message answers nothing, a reply picks its own. */
  const checkKind = Effect.fn("LocalAccess.checkKind")(function* (input: LocalDraftInput) {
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
  });

  const attachmentsFrom = Effect.fn("LocalAccess.attachmentFiles")(function* (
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
   * Who a new message is from: the address asked for, else the first of the connection's
   * accounts. A draft for a connection that may use every account leaves it to the app.
   */
  const senderFor = Effect.fn("LocalAccess.newMessageSender")(function* (
    from: string | undefined,
    choice: "appMayChoose" | "serverChooses",
  ) {
    const caller = yield* LocalCaller;
    const accounts = yield* store.listAccounts;
    const allowed = accounts.filter((account) => caller.accountIds.includes(account.id));
    const senderIn = (account: Account, address: string) => ({
      accountId: account.id,
      fromAddress: address,
    });
    if (from !== undefined) {
      const parsedFrom = parseAddressInput(from)?.address ?? from;
      for (const account of allowed) {
        const identity = account.identities.find((candidate) =>
          sameAddress(candidate.address, parsedFrom),
        );
        if (identity !== undefined) return senderIn(account, identity.address);
      }
      return yield* invalid(
        "That from address is not one this connection may write from.",
        "Use one of the addresses overview lists.",
      );
    }
    if (choice === "appMayChoose" && allowed.length === accounts.length) return null;
    for (const account of allowed) {
      const identity = account.identities[0];
      if (identity !== undefined) return senderIn(account, identity.address);
    }
    return yield* invalid(
      "This connection may not use an account with a sending address.",
      "Ask the owner to allow an account for this connection.",
    );
  });

  return { checkKind, attachmentsFrom, answeredMessage, senderFor };
});
