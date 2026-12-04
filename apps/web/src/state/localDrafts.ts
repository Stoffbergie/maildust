import {
  MAIL_METHODS,
  type Address,
  type LocalDraftOutcome,
  type LocalDraftRequest,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { textToHtml } from "../lib/html";
import { randomId } from "../lib/utils";
import * as MailClient from "../rpc/client";
import { mailRuntime } from "../rpc/runtime";
import { startDraftPersistence } from "./draftPersistence";
import {
  type ComposeAttachment,
  chooseSender,
  startMessageWith,
  startReply,
  updateDraftWith,
} from "./compose";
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

/** Opens a draft a local connection asked for, the way the owner would have started it. */
function openRequested(request: LocalDraftRequest): LocalDraftOutcome {
  const attachments = attachmentsOf(request);
  if (request.answering === null || request.kind === "new") {
    const draftId = startMessageWith({
      to: request.to,
      cc: request.cc,
      bcc: request.bcc,
      subject: request.subject,
      body: request.body,
      attachments,
    });
    if (request.sender !== null) {
      chooseSender(draftId, request.sender.accountId, request.sender.fromAddress);
    }
    return "opened";
  }
  const { detail, row, inboxAtReply } = request.answering;
  const started = startReply(request.kind, detail, row, {
    scopeKey: placeScopeKey("inbox", null),
    inboxAtReply: row === null ? null : inboxAtReply,
  });
  if (started.alreadyWriting) return "ownerWriting";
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
  return "opened";
}

/** Opens the request unless its deadline to open has passed. */
function openInTime(request: LocalDraftRequest): LocalDraftOutcome | null {
  if (Date.now() >= Date.parse(request.openBy)) return null;
  return openRequested(request);
}

/**
 * Drafts local connections ask for, opened in the composer while this window is up, each
 * reported back so the caller learns what the owner sees. It listens once stored drafts are
 * back, so an owner's reply in progress is found, and only while the composer is on screen.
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
      Effect.sync(() => openInTime(request)).pipe(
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
