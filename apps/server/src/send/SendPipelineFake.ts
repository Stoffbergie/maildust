import {
  ConversationId,
  DraftInvalidError,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MailControllerUnavailableError,
  MessageKey,
  SendNotFoundError,
  isFinishedSendState,
  type Draft,
  type SendId,
  type SendMessageInput,
  type SendState,
  type SendStatus,
} from "@maildust/contracts";
import { writtenText } from "@maildust/shared/quotedMail";
import { snippetText } from "@maildust/shared/snippet";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as FakeMailData from "../fake/FakeMailData.ts";
import {
  type FakeMailState,
  type FakeMessage,
  findMessage,
  isoAt,
  makeRowId,
  placementIn,
} from "../fake/fakeSeed.ts";
import * as SendPipeline from "./SendPipeline.ts";

const STEP_DELAY = "150 millis";
/** How long the fake Sent copy takes to appear after Mail accepted the message. */
const SENT_COPY_DELAY = "1200 millis";
const ADDRESS_PATTERN = /^[^\s@]+@[^\s@]+$/;

const validateDraft = Effect.fn("SendPipelineFake.validateDraft")(function* (
  state: FakeMailState,
  draft: Draft,
) {
  const account = state.accounts.find((candidate) => candidate.id === draft.accountId);
  if (account === undefined) return yield* new DraftInvalidError({ reason: "unknownAccount" });
  if (!account.identities.some((identity) => identity.address === draft.fromAddress)) {
    return yield* new DraftInvalidError({ reason: "senderNotOnAccount" });
  }
  const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
  if (recipients.length === 0) return yield* new DraftInvalidError({ reason: "noRecipients" });
  if (recipients.some((recipient) => !ADDRESS_PATTERN.test(recipient.address))) {
    return yield* new DraftInvalidError({ reason: "invalidAddress" });
  }
  const attachmentBytes = draft.attachments.reduce(
    (total, attachment) => total + attachment.data.byteLength,
    0,
  );
  if (attachmentBytes > MAX_DRAFT_ATTACHMENT_BYTES) {
    return yield* new DraftInvalidError({ reason: "attachmentTooLarge" });
  }
});

function fileSentCopy(
  state: FakeMailState,
  input: SendMessageInput,
  nowMillis: number,
): readonly [FakeMessage | undefined, FakeMailState] {
  const { draft } = input;
  const sentMailbox = state.mailboxes.find(
    (mailbox) => mailbox.accountId === draft.accountId && mailbox.role === "sent",
  );
  if (sentMailbox === undefined) return [undefined, state];
  const original =
    draft.replyContext === null ? undefined : findMessage(state, draft.replyContext.original);
  const account = state.accounts.find((candidate) => candidate.id === draft.accountId);
  const placement = placementIn(state, sentMailbox);
  const rowId = state.nextRowId;
  const key = MessageKey.make(`<sent-${input.sendId}@mailbridge.example>`);
  const message: FakeMessage = {
    bodyDownloaded: true,
    summary: {
      id: makeRowId(rowId),
      key,
      conversationId:
        original?.summary.conversationId ?? ConversationId.make(`conv-${draft.accountId}-${rowId}`),
      accountId: draft.accountId,
      mailboxId: placement.mailboxId,
      subject: draft.subject,
      from: {
        name:
          account?.identities.find((identity) => identity.address === draft.fromAddress)?.name ??
          null,
        address: draft.fromAddress,
      },
      receivedAt: isoAt(nowMillis),
      snippet: snippetText(writtenText(draft.text).trim() || draft.text).slice(0, 140),
      isRead: true,
      isFlagged: false,
      hasAttachments: draft.attachments.length > 0,
      labels: placement.labels,
    },
    sentAt: isoAt(nowMillis),
    to: draft.to,
    cc: draft.cc,
    replyTo: [],
    replyHeaders: {
      messageId: key,
      inReplyTo: draft.replyContext?.inReplyTo ?? null,
      references: draft.replyContext?.references ?? [],
    },
    html: draft.html ?? "",
    text: draft.text,
    attachments: [],
  };
  const messages = new Map(state.messages);
  messages.set(message.summary.id, message);
  return [message, { ...state, messages, nextRowId: rowId + 1 }];
}

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;
  const config = yield* ServerConfig.ServerConfig;
  const sends = yield* Ref.make(new Map<SendId, SubscriptionRef.SubscriptionRef<SendStatus>>());
  const scope = yield* Effect.scope;

  const statusAt = Effect.fn("SendPipelineFake.statusAt")(function* (
    sendId: SendId,
    state: SendState,
  ) {
    return { sendId, state, updatedAt: isoAt(yield* Clock.currentTimeMillis) };
  });

  const progress = Effect.fn("SendPipelineFake.progress")(function* (
    input: SendMessageInput,
    status: SubscriptionRef.SubscriptionRef<SendStatus>,
  ) {
    for (const step of ["building", "handingToMail", "sending"] as const) {
      yield* Effect.sleep(STEP_DELAY);
      yield* SubscriptionRef.set(status, yield* statusAt(input.sendId, { _tag: step }));
    }
    yield* Effect.sleep(STEP_DELAY);
    const sentKey = MessageKey.make(`<sent-${input.sendId}@mailbridge.example>`);
    const acceptedAt = isoAt(yield* Clock.currentTimeMillis);
    yield* SubscriptionRef.set(
      status,
      yield* statusAt(input.sendId, { _tag: "accepted", acceptedAt, messageKey: sentKey }),
    );
    yield* Effect.sleep(SENT_COPY_DELAY);
    const now = yield* Clock.currentTimeMillis;
    yield* data.modify((state) => {
      const [message, next] = fileSentCopy(state, input, now);
      if (message === undefined) return [undefined, next, undefined] as const;
      return [
        undefined,
        next,
        {
          mailboxIds: [message.summary.mailboxId],
          messageIds: [message.summary.id],
          messageKeys: [message.summary.key],
        },
      ] as const;
    });
    yield* SubscriptionRef.set(
      status,
      yield* statusAt(input.sendId, {
        _tag: "delivered",
        deliveredAt: isoAt(now),
        messageKey: sentKey,
      }),
    );
  });

  const submit = Effect.fn("SendPipelineFake.submit")(function* (input: SendMessageInput) {
    const existing = (yield* Ref.get(sends)).get(input.sendId);
    if (existing !== undefined) return yield* SubscriptionRef.get(existing);
    if (config.scripting === "readonly") {
      return yield* new MailControllerUnavailableError({ reason: "readOnly" });
    }
    yield* validateDraft(yield* data.read, input.draft);
    const initial = yield* statusAt(input.sendId, { _tag: "queued" });
    const status = yield* SubscriptionRef.make(initial);
    yield* Ref.update(sends, (current) => new Map(current).set(input.sendId, status));
    yield* progress(input, status).pipe(Effect.forkIn(scope));
    return initial;
  });

  const statusChanges = (sendId: SendId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const status = (yield* Ref.get(sends)).get(sendId);
        if (status === undefined) return yield* new SendNotFoundError({ sendId });
        return SubscriptionRef.changes(status).pipe(
          Stream.takeUntil((current) => isFinishedSendState(current.state)),
        );
      }),
    );

  return SendPipeline.SendPipeline.of({ submit, statusChanges });
});

export const layer = Layer.effect(SendPipeline.SendPipeline, make).pipe(
  Layer.provide(FakeMailData.layer),
);
