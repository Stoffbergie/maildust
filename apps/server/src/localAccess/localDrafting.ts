import {
  type LocalDraft,
  type LocalDraftAnswering,
  type LocalDraftInput,
  type MessageSummary,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";

import * as MailStore from "../store/MailStore.ts";
import { LocalDrafts } from "./LocalDrafts.ts";
import { makeLocalComposing } from "./localComposing.ts";
import { placeScope } from "./localScope.ts";

/** Drafts for the owner to check and send in the app: nothing here sends. */
export const makeLocalDrafting = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const drafts = yield* LocalDrafts;
  const composing = yield* makeLocalComposing;

  /**
   * What the app's reply starts from. Sending it settles the conversation's inbox mail as the
   * app's own reply does, unless the conversation also holds mail in other accounts.
   */
  const answeringFor = Effect.fn("LocalAccess.answeringFor")(function* (input: LocalDraftInput) {
    const { message, messages, elsewhere } = yield* composing.answeredMessage(input);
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

  const draft = Effect.fn("LocalAccess.draft")(function* (input: LocalDraftInput) {
    yield* composing.checkKind(input);
    const isNew = input.kind === "new";
    const answering = isNew ? null : yield* answeringFor(input);
    const sender = isNew ? yield* composing.senderFor(input.from, "appMayChoose") : null;
    const attachments = yield* composing.attachmentsFrom(input.attachments ?? []);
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
