// @effect-diagnostics nodeBuiltinImport:off -- Temp file names use Node's CSPRNG for atomic saves.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ConversationId,
  DraftInvalidError,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MAX_SCHEDULED_SENDS,
  ScheduledSend,
  ScheduledSendRefusedError,
  type CancelScheduledSendResult,
  type Draft,
  type MessageKey,
  type ScheduleSendInput,
  type ScheduledSendList,
  type SendFailureReason,
  type SendId,
  type SendMessageInput,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { Snoozes } from "../snooze/Snoozes.ts";
import * as MailStore from "../store/MailStore.ts";
import * as SendPipeline from "./SendPipeline.ts";

const REAL_FILE_NAME = "scheduled-sends.json";
const SAMPLE_FILE_NAME = "scheduled-sends-sample.json";
const OWNER_ONLY = 0o600;
const LONGEST_SLEEP_MILLIS = 60_000;
const ADDRESS_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+$/;

const ScheduledFileJson = Schema.fromJsonString(
  Schema.Struct({ scheduled: Schema.Array(ScheduledSend) }),
);
const decodeScheduled = Schema.decodeUnknownEffect(ScheduledFileJson);
const encodeScheduled = Schema.encodeEffect(ScheduledFileJson);

const NOT_SAVED = new ScheduledSendRefusedError({ reason: "notSaved" });

const SEND_FAILURE_MESSAGES: Readonly<Record<SendFailureReason, string>> = {
  mailNotRunning: "Apple Mail is not running. Open Mail and try again.",
  automationDenied:
    "Maildust is not allowed to control Apple Mail. Allow it in System Settings, Privacy & Security, Automation.",
  importFailed: "Mail could not take the message.",
  rejectedByMail: "Mail refused to send the message.",
  timedOut: "Mail did not respond in time.",
  readOnly: "Maildust is running read-only, so it does not send.",
  lostTrack: "Maildust lost track of this message while sending.",
};

function sortSoonestFirst(items: ReadonlyArray<ScheduledSend>): ReadonlyArray<ScheduledSend> {
  return [...items].toSorted((left, right) => Date.parse(left.sendAt) - Date.parse(right.sendAt));
}

/**
 * Holds messages scheduled for Send Later on disk, dispatches them through the send pipeline
 * when due, and registers follow-up reminders once Mail accepts an immediate or scheduled send.
 */
export class ScheduledSends extends Context.Service<
  ScheduledSends,
  {
    readonly list: Effect.Effect<ScheduledSendList>;
    readonly changes: Stream.Stream<ScheduledSendList>;
    readonly schedule: (
      input: ScheduleSendInput,
    ) => Effect.Effect<ScheduledSend, DraftInvalidError | ScheduledSendRefusedError>;
    readonly cancel: (
      id: SendId,
    ) => Effect.Effect<CancelScheduledSendResult, ScheduledSendRefusedError>;
    /** Registers a follow-up reminder once `sendId` is accepted or delivered, if `remindAt` is set. */
    readonly attachFollowUp: (input: SendMessageInput) => Effect.Effect<void>;
  }
>()("@maildust/server/send/ScheduledSends") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* MailStore.MailStore;
  const sendPipeline = yield* SendPipeline.SendPipeline;
  const snoozes = yield* Snoozes;
  const fileSystem = yield* FileSystem.FileSystem;
  const layerScope = yield* Effect.scope;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const read = exists
    ? yield* fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeScheduled(text)),
        Effect.map((file) => sortSoonestFirst(file.scheduled)),
        Effect.result,
      )
    : null;
  let initial: ReadonlyArray<ScheduledSend> = [];
  let writable = true;
  if (read !== null && read._tag === "Success") initial = read.success;
  if (read !== null && read._tag === "Failure") {
    const setAside = `${path}.unreadable-${yield* Clock.currentTimeMillis}`;
    const moved = yield* fileSystem.rename(path, setAside).pipe(Effect.result);
    if (moved._tag === "Success") {
      yield* Effect.logWarning(
        `Scheduled sends could not be read; the file was set aside as ${setAside}.`,
      );
    } else {
      writable = false;
      yield* Effect.logError(
        "Scheduled sends could not be read or set aside; new scheduled sends will not overwrite it.",
      );
    }
  }

  const itemsRef = yield* SubscriptionRef.make<ReadonlyArray<ScheduledSend>>(initial);
  const writes = yield* Semaphore.make(1);
  const wakeSignal = yield* Queue.sliding<void>(1);

  const saveDisk = Effect.fn("ScheduledSends.saveDisk")(
    function* (scheduled: ReadonlyArray<ScheduledSend>) {
      if (!writable) return yield* NOT_SAVED;
      const encoded = yield* encodeScheduled({ scheduled });
      const temp = `${path}.${NodeCrypto.randomUUID()}.tmp`;
      yield* fileSystem.makeDirectory(directory, { recursive: true }).pipe(
        Effect.andThen(fileSystem.writeFileString(temp, encoded, { mode: OWNER_ONLY })),
        Effect.andThen(fileSystem.rename(temp, path)),
        Effect.tapError(() => fileSystem.remove(temp).pipe(Effect.ignore)),
      );
    },
    Effect.mapError(() => NOT_SAVED),
  );

  const validateDraft = Effect.fn("ScheduledSends.validateDraft")(function* (draft: Draft) {
    const accounts = yield* store.listAccounts.pipe(
      Effect.mapError(() => new DraftInvalidError({ reason: "unknownAccount" })),
    );
    const account = accounts.find((candidate) => candidate.id === draft.accountId);
    if (account === undefined) return yield* new DraftInvalidError({ reason: "unknownAccount" });
    const sender = draft.fromAddress.toLowerCase();
    if (!account.identities.some((identity) => identity.address.toLowerCase() === sender)) {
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

  const attachFollowUp = Effect.fn("ScheduledSends.attachFollowUp")(function* (
    input: SendMessageInput,
  ) {
    const remindAt = input.remindAt;
    if (remindAt === undefined) return;
    const baseKeys: Array<MessageKey> = [...(input.existingKeys ?? [])];
    if (input.draft.replyContext !== null) {
      baseKeys.push(input.draft.replyContext.original.key);
    }
    const fallbackConversationId =
      input.conversationId ?? ConversationId.make(`followup-${input.sendId}`);
    const watch = sendPipeline.statusChanges(input.sendId).pipe(
      Stream.filter(
        (status) => status.state._tag === "accepted" || status.state._tag === "delivered",
      ),
      Stream.take(1),
      Stream.runForEach((status) => {
        const messageKey =
          status.state._tag === "accepted" || status.state._tag === "delivered"
            ? status.state.messageKey
            : undefined;
        const keys = [...new Set(messageKey === undefined ? baseKeys : [messageKey, ...baseKeys])];
        if (keys.length === 0) return Effect.void;
        return snoozes
          .apply({
            command: { _tag: "snooze", wakeAt: remindAt, reason: { _tag: "noReply" } },
            targets: [{ conversationId: fallbackConversationId, keys }],
          })
          .pipe(
            Effect.asVoid,
            Effect.catch(() =>
              Effect.logWarning(`Could not save follow-up reminder for send ${input.sendId}.`),
            ),
          );
      }),
      Effect.ignore,
    );
    yield* watch.pipe(Effect.forkIn(layerScope));
  });

  const recordFailure = Effect.fn("ScheduledSends.recordFailure")(function* (
    item: ScheduledSend,
    message: string,
  ) {
    yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(itemsRef);
        if (current.some((candidate) => candidate.id === item.id)) return;
        const next = sortSoonestFirst([...current, { ...item, failure: message }]);
        yield* saveDisk(next);
        yield* SubscriptionRef.set(itemsRef, next);
      }),
    );
  });

  const watchDispatchedFailure = (item: ScheduledSend) =>
    sendPipeline.statusChanges(item.id).pipe(
      Stream.filter((status) => status.state._tag === "failed"),
      Stream.take(1),
      Stream.runForEach((status) =>
        status.state._tag === "failed"
          ? recordFailure(item, SEND_FAILURE_MESSAGES[status.state.reason]).pipe(
              Effect.catch(() =>
                Effect.logWarning(`Could not save failed scheduled send ${item.id}.`),
              ),
            )
          : Effect.void,
      ),
      Effect.ignore,
      Effect.forkIn(layerScope),
    );

  const dispatchDue = Effect.gen(function* () {
    const due = yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* SubscriptionRef.get(itemsRef);
        const ready = current.filter(
          (item) => item.failure === undefined && Date.parse(item.sendAt) <= now,
        );
        if (ready.length === 0) return [] as ReadonlyArray<ScheduledSend>;
        const readyIds = new Set(ready.map((item) => item.id));
        const remaining = current.filter((item) => !readyIds.has(item.id));
        yield* saveDisk(remaining);
        yield* SubscriptionRef.set(itemsRef, remaining);
        return ready;
      }),
    );
    for (const item of due) {
      const sendInput: SendMessageInput = {
        sendId: item.id,
        draft: item.draft,
        ...(item.remindAt === undefined ? {} : { remindAt: item.remindAt }),
        ...(item.conversationId === null ? {} : { conversationId: item.conversationId }),
        ...(item.existingKeys.length === 0 ? {} : { existingKeys: item.existingKeys }),
      };
      yield* sendPipeline.submit(sendInput).pipe(
        Effect.andThen(attachFollowUp(sendInput)),
        Effect.andThen(watchDispatchedFailure(item)),
        Effect.catch((error) => {
          const message =
            error instanceof Error ? error.message : "Maildust could not send this message.";
          return Effect.logWarning(
            `Scheduled send ${item.id} could not be submitted: ${message}`,
          ).pipe(
            Effect.andThen(
              recordFailure(item, message).pipe(
                Effect.catch(() =>
                  Effect.logWarning(`Could not save failed scheduled send ${item.id}.`),
                ),
              ),
            ),
          );
        }),
      );
    }
  });

  const untilNextSend = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const soonest = (yield* SubscriptionRef.get(itemsRef))
      .filter((item) => item.failure === undefined)
      .reduce((earliest, item) => Math.min(earliest, Date.parse(item.sendAt)), Infinity);
    return Math.max(0, Math.min(soonest - now, LONGEST_SLEEP_MILLIS));
  });

  const loop = Effect.forever(
    Effect.gen(function* () {
      const ok = yield* dispatchDue.pipe(
        Effect.as(true),
        Effect.catch(() =>
          Effect.logWarning("Could not check scheduled sends.").pipe(Effect.as(false)),
        ),
      );
      const delay = ok ? yield* untilNextSend : LONGEST_SLEEP_MILLIS;
      yield* Queue.take(wakeSignal).pipe(
        Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void }),
      );
    }),
  );
  yield* loop.pipe(Effect.forkScoped);

  const schedule = Effect.fn("ScheduledSends.schedule")(function* (input: ScheduleSendInput) {
    yield* validateDraft(input.draft);
    const now = yield* Clock.currentTimeMillis;
    if (Date.parse(input.sendAt) <= now) {
      return yield* new ScheduledSendRefusedError({ reason: "pastTime" });
    }
    if (input.remindAt !== undefined && Date.parse(input.remindAt) <= Date.parse(input.sendAt)) {
      return yield* new ScheduledSendRefusedError({ reason: "remindBeforeSend" });
    }
    const created: ScheduledSend = {
      id: input.id,
      sendAt: input.sendAt,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      draft: input.draft,
      ...(input.composer === undefined ? {} : { composer: input.composer }),
      conversationId: input.conversationId,
      existingKeys: input.existingKeys ?? [],
      ...(input.remindAt === undefined ? {} : { remindAt: input.remindAt }),
    };
    const saved = yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(itemsRef);
        const existing = current.find((item) => item.id === input.id);
        if (existing !== undefined) return existing;
        if (current.length >= MAX_SCHEDULED_SENDS) {
          return yield* new ScheduledSendRefusedError({ reason: "queueFull" });
        }
        const next = sortSoonestFirst([...current, created]);
        yield* saveDisk(next);
        yield* SubscriptionRef.set(itemsRef, next);
        return created;
      }),
    );
    yield* Queue.offer(wakeSignal, undefined);
    return saved;
  });

  const cancel = Effect.fn("ScheduledSends.cancel")(function* (id: SendId) {
    const result = yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(itemsRef);
        const found = current.find((item) => item.id === id);
        if (found === undefined) return { cancelled: false, item: null };
        const next = current.filter((item) => item.id !== id);
        yield* saveDisk(next);
        yield* SubscriptionRef.set(itemsRef, next);
        return { cancelled: true, item: found };
      }),
    );
    if (result.cancelled) yield* Queue.offer(wakeSignal, undefined);
    return result;
  });

  const list = Effect.map(SubscriptionRef.get(itemsRef), (scheduled) => ({ scheduled }));
  const changes = SubscriptionRef.changes(itemsRef).pipe(
    Stream.map((scheduled): ScheduledSendList => ({ scheduled })),
  );

  return ScheduledSends.of({ list, changes, schedule, cancel, attachFollowUp });
});

export const layer = Layer.effect(ScheduledSends, make).pipe(Layer.provide(NodeServices.layer));
