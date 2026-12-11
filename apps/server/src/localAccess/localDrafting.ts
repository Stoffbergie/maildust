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
import { parseAddressList, placeScope } from "./localScope.ts";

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
    const to = yield* parseAddressList(input.to);
    const cc = yield* parseAddressList(input.cc);
    const bcc = yield* parseAddressList(input.bcc);
    const outcome = yield* drafts.open({
      kind: input.kind,
      answering,
      sender,
      to,
      cc,
      bcc,
      subject: input.subject ?? "",
      body: input.body ?? "",
      attachments,
    });
    let detail: string;
    if (outcome === "opened") {
      detail = "The draft is open in Maildust for the owner to check and send. Nothing was sent.";
    } else if (outcome === "queued") {
      detail =
        "Maildust's window is closed, so the draft was saved to the top of the owner's inbox for them to review and send. Nothing was sent.";
    } else {
      detail =
        "The owner is already writing a reply in this conversation, so Maildust left theirs as it is and added nothing.";
    }
    const result: LocalDraft = { outcome, detail };
    return result;
  });

  return { draft };
});
