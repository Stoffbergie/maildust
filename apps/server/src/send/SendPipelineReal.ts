import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DraftInvalidError,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MailControllerUnavailableError,
  SendFailureReason,
  SendNotFoundError,
  type AccountId,
  type Draft,
  type Mailbox,
  type MessageSummary,
  type SendId,
  type SendMessageInput,
  type SendState,
  type SendStatus,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as MailEngine from "../engine/MailEngine.ts";
import * as MailEngineReal from "../engine/MailEngineReal.ts";
import { MailScripting, type MailScriptError } from "../engine/MailScripting.ts";
import * as MailScriptingLayer from "../engine/MailScriptingLayer.ts";
import {
  deleteImportedScript,
  importMailboxScript,
  keepMailInvisibleScript,
  redirectAndSendScript,
} from "../engine/scripts/sendScripts.ts";
import * as MailStore from "../store/MailStore.ts";
import { buildMessage, draftRecipients, recipientAddresses } from "./buildMessage.ts";
import { toMbox } from "./mboxFile.ts";
import * as SendPipeline from "./SendPipeline.ts";

const ADDRESS_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+$/;
const IMPORT_FOLDER_PATTERN = /^Import(-\d+)?$/;
const IMPORT_POLL_INTERVAL = "100 millis";
const DELIVERY_POLL_INTERVAL = "500 millis";
const SENT_LOOKBACK = 50;
const SEND_SCRIPT_TIMEOUT_MILLIS = 60_000;

/** A step that ended the send, with the reason the client sees. */
class SendStopped extends Schema.TaggedError<SendStopped>()("SendStopped", {
  reason: SendFailureReason,
}) {}

function isFinished(state: SendState): boolean {
  return state._tag === "delivered" || state._tag === "failed";
}

function normaliseKey(key: string): string {
  return key.trim().replace(/^</, "").replace(/>$/, "").toLowerCase();
}

function sendFailureFor(error: MailScriptError): SendFailureReason {
  switch (error.reason) {
    case "mailNotRunning":
      return "mailNotRunning";
    case "automationDenied":
      return "automationDenied";
    case "timedOut":
    case "workerFailed":
      return "timedOut";
    case "scriptFailed":
      return "rejectedByMail";
  }
}

function packageName(sendId: SendId, uuid: string): string {
  const fromSendId = sendId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  return `Mailbridge${fromSendId}${uuid.replaceAll("-", "").slice(0, 8)}`;
}

function senderDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const scripting = yield* MailScripting;
  const engine = yield* MailEngine.MailEngine;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const layerScope = yield* Effect.scope;
  const home = yield* Config.String("HOME");
  const importTimeoutMillis =
    1000 *
    (yield* Config.Int("MAILBRIDGE_SEND_IMPORT_TIMEOUT_SECONDS").pipe(Config.withDefault(15)));
  const deliveryTimeoutMillis =
    1000 *
    (yield* Config.Int("MAILBRIDGE_SEND_DELIVERY_TIMEOUT_SECONDS").pipe(Config.withDefault(120)));
  const outgoingDirectory = path.join(
    home,
    "Library",
    "Application Support",
    "Mailbridge",
    "outgoing",
  );

  const sends = yield* Ref.make(new Map<SendId, SubscriptionRef.SubscriptionRef<SendStatus>>());
  const oneAtATime = yield* Semaphore.make(1);

  const statusAt = Effect.fn("SendPipelineReal.statusAt")(function* (
    sendId: SendId,
    state: SendState,
  ) {
    const status: SendStatus = {
      sendId,
      state,
      updatedAt: DateTime.formatIso(yield* DateTime.now),
    };
    return status;
  });

  const validateDraft = Effect.fn("SendPipelineReal.validateDraft")(function* (draft: Draft) {
    const accounts = yield* store.listAccounts.pipe(
      Effect.mapError(() => new MailControllerUnavailableError({ reason: "failed" })),
    );
    const account = accounts.find((candidate) => candidate.id === draft.accountId);
    if (account === undefined) return yield* new DraftInvalidError({ reason: "unknownAccount" });
    const sender = draft.fromAddress.toLowerCase();
    if (!account.addresses.some((address) => address.toLowerCase() === sender)) {
      return yield* new DraftInvalidError({ reason: "senderNotOnAccount" });
    }
    const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
    if (recipients.length === 0) return yield* new DraftInvalidError({ reason: "noRecipients" });
    const addresses = [draft.fromAddress, ...recipients.map((recipient) => recipient.address)];
    if (addresses.some((address) => !ADDRESS_PATTERN.test(address))) {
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

  const findImported = Effect.fn("SendPipelineReal.findImported")(function* (
    name: string,
    messageKey: string,
  ) {
    const mailboxes = yield* store.listMailboxes;
    const candidates = mailboxes.filter(
      (mailbox) =>
        mailbox.path.length === 2 &&
        mailbox.path[1] === name &&
        IMPORT_FOLDER_PATTERN.test(mailbox.path[0] ?? ""),
    );
    for (const mailbox of candidates) {
      const page = yield* store.listMessages({
        scope: { _tag: "mailbox", mailboxId: mailbox.id },
        limit: 5,
      });
      const message = page.messages.find((candidate) => normaliseKey(candidate.key) === messageKey);
      if (message !== undefined) return Option.some({ mailbox, message });
    }
    return Option.none<{ readonly mailbox: Mailbox; readonly message: MessageSummary }>();
  });

  const findInSent = Effect.fn("SendPipelineReal.findInSent")(function* (
    accountId: AccountId,
    messageKey: string,
  ) {
    const mailboxes = yield* store.listMailboxes;
    const sent = mailboxes.find(
      (mailbox) => mailbox.accountId === accountId && mailbox.role === "sent",
    );
    if (sent === undefined) return Option.none<MessageSummary>();
    const page = yield* store.listMessages({
      scope: { _tag: "mailbox", mailboxId: sent.id },
      limit: SENT_LOOKBACK,
    });
    return Option.fromUndefinedOr(
      page.messages.find((candidate) => normaliseKey(candidate.key) === messageKey),
    );
  });

  /** Polls until `lookup` finds something or the time is up. Store errors count as not yet. */
  const pollFor = Effect.fn("SendPipelineReal.pollFor")(function* <A, E>(
    lookup: Effect.Effect<Option.Option<A>, E>,
    timeoutMillis: number,
    interval: "100 millis" | "500 millis",
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMillis;
    for (;;) {
      const found = yield* lookup.pipe(Effect.orElseSucceed(() => Option.none<A>()));
      if (Option.isSome(found)) return found;
      if ((yield* Clock.currentTimeMillis) >= deadline) return Option.none<A>();
      yield* Effect.sleep(interval);
    }
  });

  const runScript = (script: Parameters<typeof scripting.run>[0]) =>
    scripting
      .run(script, { timeoutMillis: SEND_SCRIPT_TIMEOUT_MILLIS })
      .pipe(Effect.mapError((error) => new SendStopped({ reason: sendFailureFor(error) })));

  const keepMailInvisible = Effect.gen(function* () {
    const mailProcess = yield* scripting.processState;
    if (!mailProcess.hidden) return;
    const minimised = yield* runScript(keepMailInvisibleScript());
    yield* Effect.logDebug(`Minimised ${minimised} hidden Mail viewer window(s) before sending.`);
  });

  const handToMail = Effect.fn("SendPipelineReal.handToMail")(function* (
    name: string,
    mbox: Uint8Array,
    messageKey: string,
  ) {
    const packagePath = path.join(outgoingDirectory, `${name}.mbox`);
    const writeAndImport = Effect.gen(function* () {
      yield* fileSystem
        .makeDirectory(packagePath, { recursive: true })
        .pipe(Effect.mapError(() => new SendStopped({ reason: "importFailed" })));
      yield* fileSystem
        .writeFile(path.join(packagePath, "mbox"), mbox)
        .pipe(Effect.mapError(() => new SendStopped({ reason: "importFailed" })));
      yield* runScript(importMailboxScript(packagePath));
      return yield* pollFor(
        findImported(name, messageKey),
        importTimeoutMillis,
        IMPORT_POLL_INTERVAL,
      );
    });
    const imported = yield* writeAndImport.pipe(
      Effect.ensuring(fileSystem.remove(packagePath, { recursive: true }).pipe(Effect.ignore)),
    );
    if (Option.isNone(imported)) return yield* new SendStopped({ reason: "importFailed" });
    return imported.value;
  });

  const deliver = Effect.fn("SendPipelineReal.deliver")(function* (
    input: SendMessageInput,
    setState: (state: SendState) => Effect.Effect<void>,
  ) {
    const { draft } = input;
    yield* setState({ _tag: "building" });
    const uuid = yield* random.uuidV4();
    const messageId = `<${uuid}@${senderDomain(draft.fromAddress)}>`;
    const messageKey = normaliseKey(messageId);
    const now = DateTime.toDateUtc(yield* DateTime.now);
    const message = yield* buildMessage({ draft, messageId, date: now }).pipe(
      Effect.mapError(() => new SendStopped({ reason: "importFailed" })),
    );
    const mbox = toMbox(message, now);

    yield* setState({ _tag: "handingToMail" });
    yield* engine.ensureMailRunning.pipe(
      Effect.mapError(
        (error) =>
          new SendStopped({
            reason: error.reason === "automationDenied" ? "automationDenied" : "mailNotRunning",
          }),
      ),
    );
    const name = packageName(input.sendId, uuid);
    const imported = yield* handToMail(name, mbox, messageKey);

    yield* setState({ _tag: "sending" });
    yield* keepMailInvisible;
    const recipients = draftRecipients(draft);
    const sendScript = redirectAndSendScript({
      importedPath: imported.mailbox.path,
      accountId: draft.accountId,
      sender: draft.fromAddress,
      to: recipientAddresses(recipients.to),
      cc: recipientAddresses(recipients.cc),
      bcc: recipientAddresses(recipients.bcc),
    });
    const reply = yield* runScript(sendScript).pipe(
      Effect.tapError((stopped) => Effect.logWarning(`Mail did not send: ${stopped.reason}.`)),
    );
    if (!reply.startsWith("true")) return yield* new SendStopped({ reason: "rejectedByMail" });

    yield* runScript(deleteImportedScript(imported.mailbox.path)).pipe(
      Effect.catch((stopped) =>
        Effect.logWarning(`Could not delete the imported copy: ${stopped.reason}.`),
      ),
    );

    const startedWaiting = yield* Clock.currentTimeMillis;
    const sentCopy = yield* pollFor(
      findInSent(draft.accountId, messageKey),
      deliveryTimeoutMillis,
      DELIVERY_POLL_INTERVAL,
    );
    if (Option.isNone(sentCopy)) return yield* new SendStopped({ reason: "timedOut" });
    const waited = (yield* Clock.currentTimeMillis) - startedWaiting;
    yield* Effect.logInfo(`The sent copy appeared after ${waited} ms.`);
    yield* setState({ _tag: "delivered", deliveredAt: DateTime.formatIso(yield* DateTime.now) });
  });

  const runSend = (
    input: SendMessageInput,
    status: SubscriptionRef.SubscriptionRef<SendStatus>,
  ) => {
    const setState = (state: SendState) =>
      statusAt(input.sendId, state).pipe(
        Effect.flatMap((next) => SubscriptionRef.set(status, next)),
      );
    return deliver(input, setState).pipe(
      Effect.catch((stopped) => setState({ _tag: "failed", reason: stopped.reason })),
      Effect.catchDefect((defect) =>
        Effect.logError("The send pipeline failed unexpectedly.", defect).pipe(
          Effect.andThen(setState({ _tag: "failed", reason: "rejectedByMail" })),
        ),
      ),
      oneAtATime.withPermits(1),
    );
  };

  const submit = Effect.fn("SendPipelineReal.submit")(function* (input: SendMessageInput) {
    const existing = (yield* Ref.get(sends)).get(input.sendId);
    if (existing !== undefined) return yield* SubscriptionRef.get(existing);
    yield* validateDraft(input.draft);
    const initial = yield* statusAt(input.sendId, { _tag: "queued" });
    const created = yield* SubscriptionRef.make(initial);
    const winner = yield* Ref.modify(sends, (current) => {
      const already = current.get(input.sendId);
      if (already !== undefined) return [already, current] as const;
      return [created, new Map(current).set(input.sendId, created)] as const;
    });
    if (winner !== created) return yield* SubscriptionRef.get(winner);
    yield* runSend(input, created).pipe(Effect.forkIn(layerScope));
    return initial;
  });

  const statusChanges = (sendId: SendId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const status = (yield* Ref.get(sends)).get(sendId);
        if (status === undefined) return yield* new SendNotFoundError({ sendId });
        return SubscriptionRef.changes(status).pipe(
          Stream.takeUntil((current) => isFinished(current.state)),
        );
      }),
    );

  return SendPipeline.SendPipeline.of({ submit, statusChanges });
});

/**
 * Sends a draft the proven way: build the message, import it into Mail, redirect it to the
 * draft's recipients, send, delete the imported copy, then wait for it in the account's Sent
 * mailbox. One send at a time; a repeated send id never sends again.
 */
export const layer = Layer.effect(SendPipeline.SendPipeline, make).pipe(
  Layer.provide(MailEngineReal.layer),
  Layer.provide(MailScriptingLayer.layer),
  Layer.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
);
