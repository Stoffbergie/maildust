import {
  MAIL_METHODS,
  type Address,
  type LocalDraftOutcome,
  type LocalDraftRequest,
} from "@maildust/contracts";
import { replyRecipients, replySender, replySubject } from "@maildust/shared/replyDraft";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { textToHtml } from "../lib/html";
import { randomId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { mailRuntime } from "../rpc/runtime";
import {
  type ComposeAttachment,
  chooseSender,
  draftsAtom,
  startMessageWith,
  startReply,
  updateDraftWith,
} from "./compose";
import { flushDraftPersistence, startDraftPersistence } from "./draftPersistence";
import { accounts } from "./mailData";
import { ownAddressesAtom } from "./places";
import { placeScopeKey } from "./scopes";

const RESUBSCRIBE = Schedule.spaced("1 second");

function attachmentsOf(request: LocalDraftRequest): ReadonlyArray<ComposeAttachment> {
  return request.attachments.map((attachment) => ({
    id: randomId(),
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    size: attachment.data.byteLength,
    data: attachment.data,
  }));
}

function withAdded(
  current: ReadonlyArray<Address>,
  added: ReadonlyArray<Address>,
): ReadonlyArray<Address> {
  const known = new Set(current.map((address) => address.address.toLowerCase()));
  return [...current, ...added.filter((address) => !known.has(address.address.toLowerCase()))];
}

/** Opens or stages a draft a local connection asked for, the way the owner would have started it. */
function acceptRequested(request: LocalDraftRequest): LocalDraftOutcome {
  const open = request.queued !== true;
  if (
    !open &&
    appAtomRegistry.get(draftsAtom).some((draft) => draft.localRequestId === request.id)
  ) {
    return "queued";
  }
  const attachments = attachmentsOf(request);
  if (request.answering === null || request.kind === "new") {
    const draftId = startMessageWith({
      to: request.to,
      cc: request.cc,
      bcc: request.bcc,
      subject: request.subject,
      body: request.body,
      attachments,
      localRequestId: request.id,
      open,
    });
    if (request.sender !== null) {
      chooseSender(draftId, request.sender.accountId, request.sender.fromAddress);
    }
    return open ? "opened" : "queued";
  }
  const { detail, row, inboxAtReply } = request.answering;
  const started = startReply(request.kind, detail, row, {
    scopeKey: placeScopeKey("inbox", null),
    inboxAtReply: row === null ? null : inboxAtReply,
    localRequestId: request.id,
    open,
  });
  if (started.alreadyWriting) {
    if (open) return "ownerWriting";
    const own = [...appAtomRegistry.get(ownAddressesAtom)];
    const base = replyRecipients(request.kind, detail, own);
    const sender = replySender(detail, appAtomRegistry.get(accounts.atom).value ?? []);
    const draftId = startMessageWith({
      to: withAdded(base.to, request.to),
      cc: withAdded(base.cc, request.cc),
      bcc: request.bcc,
      subject: request.subject === "" ? replySubject(request.kind, detail) : request.subject,
      body: request.body,
      attachments,
      localRequestId: request.id,
      open: false,
    });
    if (sender !== null) chooseSender(draftId, sender.accountId, sender.fromAddress);
    return "queued";
  }
  const html = request.body === "" ? "" : textToHtml(request.body);
  updateDraftWith(started.draftId, (draft) => {
    const cc = withAdded(draft.cc, request.cc);
    const bcc = withAdded(draft.bcc, request.bcc);
    return {
      to: withAdded(draft.to, request.to),
      cc,
      bcc,
      showCcBcc: cc.length + bcc.length > 0,
      initialHtml: html,
      html,
      text: request.body,
      attachments: [...draft.attachments, ...attachments],
    };
  });
  return open ? "opened" : "queued";
}

/** Accepts a live request unless its deadline has passed, or stages a queued draft without stealing focus. */
function handleRequest(request: LocalDraftRequest): Effect.Effect<LocalDraftOutcome | null> {
  if (request.queued !== true && Date.now() >= Date.parse(request.openBy)) {
    return Effect.succeed(null);
  }
  const outcome = acceptRequested(request);
  if (request.queued !== true) return Effect.succeed(outcome);
  return Effect.promise(() => flushDraftPersistence()).pipe(
    Effect.map((saved) => (saved === "saved" ? outcome : null)),
  );
}

/**
 * Drafts local connections ask for: live requests open in the composer right away, while drafts
 * queued while Maildust was closed are staged quietly into the inbox's top Drafts group and
 * persisted to IndexedDB before acknowledging them to the server.
 */
export const localDraftsAtom = mailRuntime.atom(() =>
  Stream.unwrap(
    Effect.promise(() => startDraftPersistence()).pipe(
      Effect.andThen(
        MailClient.MailClient.useSync((client) => client[MAIL_METHODS.localAccessDrafts]({})),
      ),
    ),
  ).pipe(
    Stream.mapEffect((request) =>
      handleRequest(request).pipe(
        Effect.flatMap((outcome) => {
          if (outcome === null) return Effect.void;
          return MailClient.MailClient.use((client) =>
            client[MAIL_METHODS.localAccessDraftReport]({ id: request.id, outcome }),
          );
        }),
      ),
    ),
    Stream.retry(RESUBSCRIBE),
  ),
);
