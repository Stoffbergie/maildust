import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DraftInvalidError,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MailControllerUnavailableError,
  MessageKey,
  SendFailureReason,
  SendNotFoundError,
  isFinishedSendState,
  type Account,
  type AccountId,
  type Draft,
  type SendId,
  type SendMessageInput,
  type SendState,
  type SendStatus,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as MailEngine from "../engine/MailEngine.ts";
import * as MailEngineReal from "../engine/MailEngineReal.ts";
import { MailScripting, type MailScriptError } from "../engine/MailScripting.ts";
import { FAILED_BEFORE_SEND_ERROR, SENDER_REJECTED_ERROR } from "../engine/scripts/sendScripts.ts";
import * as MailScriptingLayer from "../engine/MailScriptingLayer.ts";
import {
  deleteAutosavedDraftsScript,
  deleteImportedScript,
  importMailboxScript,
  redirectAndSendScript,
} from "../engine/scripts/sendScripts.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { buildMessage, draftRecipients, recipientAddresses } from "./buildMessage.ts";
import { toMbox } from "./mboxFile.ts";
import * as SendActivity from "./SendActivity.ts";
import * as SendPipeline from "./SendPipeline.ts";

const ADDRESS_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+$/;
const IMPORT_FALLBACK_INTERVAL = "2 seconds";
const DELIVERY_FALLBACK_INTERVAL = "5 seconds";
const SEND_SCRIPT_TIMEOUT_MILLIS = 60_000;
const AUTOSAVED_DRAFT_WAIT_MILLIS = 10_000;

/**
 * A step that ended the send, with the reason the client sees and whether the message may have
 * gone out anyway, which decides whether a retry is safe.
 */
class SendStopped extends Schema.TaggedError<SendStopped>()("SendStopped", {
  reason: SendFailureReason,
  mayHaveSent: Schema.Boolean,
}) {}

function notSent(reason: SendFailureReason): SendStopped {
  return new SendStopped({ reason, mayHaveSent: false });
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
    case "skipped":
      return "rejectedByMail";
    case "readOnly":
      return "readOnly";
  }
}

/**
 * Whether a failed send script may still have sent. It did not when it never started, when Mail
 * refused permission, or when the script reports it stopped before `send`. Anything else, a cut
 * off script or an error from `send` itself, may have sent.
 */
function sendScriptMayHaveSent(error: MailScriptError): boolean {
  switch (error.reason) {
    case "automationDenied":
    case "readOnly":
    case "skipped":
      return false;
    case "mailNotRunning":
      return error.errorNumber !== null;
    case "scriptFailed":
      return (
        error.errorNumber !== SENDER_REJECTED_ERROR &&
        error.errorNumber !== FAILED_BEFORE_SEND_ERROR
      );
    case "timedOut":
    case "workerFailed":
      return true;
  }
}

function senderRejected(error: MailScriptError): boolean {
  return error.reason === "scriptFailed" && error.errorNumber === SENDER_REJECTED_ERROR;
}

function senderNameFor(accounts: ReadonlyArray<Account>, draft: Draft): string | null {
  const account = accounts.find((candidate) => candidate.id === draft.accountId);
  const sender = draft.fromAddress.toLowerCase();
  const identity = account?.identities.find((entry) => entry.address.toLowerCase() === sender);
  return identity?.name ?? null;
}

function packageName(sendId: SendId, uuid: string): string {
  const fromSendId = sendId.replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  return `Maildust${fromSendId}${uuid.replaceAll("-", "").slice(0, 8)}`;
}

function messageIdKey(messageId: string): MessageKey {
  return MessageKey.make(messageId);
}

function senderDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1);
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const sendActivity = yield* SendActivity.SendActivity;
  const scripting = yield* MailScripting;
  const engine = yield* MailEngine.MailEngine;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const layerScope = yield* Effect.scope;
  const home = yield* Config.String("HOME");
  const importTimeoutMillis =
    1000 * (yield* Config.Int("MAILDUST_SEND_IMPORT_TIMEOUT_SECONDS").pipe(Config.withDefault(15)));
  const deliveryTimeoutMillis =
    1000 *
    (yield* Config.Int("MAILDUST_SEND_DELIVERY_TIMEOUT_SECONDS").pipe(Config.withDefault(120)));
  const outgoingDirectory = path.join(
    home,
    "Library",
    "Application Support",
    "Maildust",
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
    if (!account.identities.some((identity) => identity.address.toLowerCase() === sender)) {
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
    return accounts;
  });

  /**
   * The account's own copy of the sent message, found by the Message-ID we built, in a Sent
   * mailbox or carrying a Gmail Sent label. The imported copy and Mail's Outbox are hidden
   * folders, so only the synced copy can match.
   */
  const findSentCopy = Effect.fn("SendPipelineReal.findSentCopy")(function* (
    accountId: AccountId,
    messageKey: MessageKey,
  ) {
    const copies = yield* store.findMessagesByKey(messageKey);
    const mailboxes = yield* store.listMailboxes;
    const sentMailboxIds = new Set(
      mailboxes
        .filter((mailbox) => mailbox.accountId === accountId && mailbox.role === "sent")
        .map((mailbox) => mailbox.id),
    );
    const sentCopy = copies.find(
      (copy) =>
        copy.accountId === accountId &&
        (sentMailboxIds.has(copy.mailboxId) ||
          copy.labels.some((label) => sentMailboxIds.has(label))),
    );
    return Option.fromUndefinedOr(sentCopy);
  });

  /**
   * Waits for `lookup` to match, waking immediately on `MailStoreWatcher.changes` (which emits an
   * initial synced event right after subscribing so no commit can slip through) with a slow safety
   * fallback tick until `timeoutMillis` elapses.
   */
  const waitForStoreMatch = Effect.fn("SendPipelineReal.waitForStoreMatch")(function* <A, E>(
    lookup: Effect.Effect<Option.Option<A>, E>,
    timeoutMillis: number,
    fallbackInterval: Duration.Input,
  ) {
    const check = lookup.pipe(Effect.orElseSucceed(() => Option.none<A>()));
    const fallbackTicks = Stream.fromEffect(Effect.sleep(fallbackInterval)).pipe(
      Stream.repeat(Schedule.forever),
    );
    return yield* Stream.merge(watcher.changes, fallbackTicks).pipe(
      Stream.mapEffect(() => check),
      Stream.filter(Option.isSome),
      Stream.map((found) => found.value),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(timeoutMillis)),
      Effect.map(Option.flatten),
    );
  });

  const runScript = (script: Parameters<typeof scripting.run>[0]) =>
    scripting
      .run(script, { timeoutMillis: SEND_SCRIPT_TIMEOUT_MILLIS })
      .pipe(Effect.mapError((error) => notSent(sendFailureFor(error))));

  const keepMailInvisible = Effect.gen(function* () {
    const minimised = yield* scripting
      .keepMailOutOfSight({ timeoutMillis: SEND_SCRIPT_TIMEOUT_MILLIS })
      .pipe(Effect.mapError((error) => notSent(sendFailureFor(error))));
    yield* Effect.logDebug(`Minimised ${minimised} hidden Mail viewer window(s) before sending.`);
  });

  const handToMail = Effect.fn("SendPipelineReal.handToMail")(function* (
    name: string,
    mbox: Uint8Array,
  ) {
    const packagePath = path.join(outgoingDirectory, `${name}.mbox`);
    const writeAndImport = Effect.gen(function* () {
      yield* fileSystem
        .makeDirectory(packagePath, { recursive: true })
        .pipe(Effect.mapError(() => notSent("importFailed")));
      yield* fileSystem
        .writeFile(path.join(packagePath, "mbox"), mbox)
        .pipe(Effect.mapError(() => notSent("importFailed")));
      yield* runScript(importMailboxScript(packagePath));
      return yield* waitForStoreMatch(
        store.findImportedMailboxPath(name),
        importTimeoutMillis,
        IMPORT_FALLBACK_INTERVAL,
      );
    });
    const imported = yield* writeAndImport.pipe(
      Effect.ensuring(fileSystem.remove(packagePath, { recursive: true }).pipe(Effect.ignore)),
    );
    if (Option.isNone(imported)) return yield* notSent("importFailed");
    return imported.value;
  });

  /**
   * Builds the message and hands it to Mail, one send at a time. Ends once Mail accepted it, with
   * the Message-ID its Sent copy will carry.
   */
  const handOver = Effect.fn("SendPipelineReal.handOver")(function* (
    input: SendMessageInput,
    fromName: string | null,
    setState: (state: SendState) => Effect.Effect<void>,
  ) {
    const { draft } = input;
    yield* setState({ _tag: "building" });
    const uuid = yield* random.uuidV4();
    const messageId = `<${uuid}@${senderDomain(draft.fromAddress)}>`;
    const now = DateTime.toDateUtc(yield* DateTime.now);
    const message = yield* buildMessage({ draft, fromName, messageId, date: now }).pipe(
      Effect.mapError(() => notSent("importFailed")),
    );
    const mbox = toMbox(message, now);

    yield* setState({ _tag: "handingToMail" });
    yield* engine.ensureMailRunning.pipe(
      Effect.mapError((error) => {
        if (error.reason === "automationDenied") return notSent("automationDenied");
        if (error.reason === "readOnly") return notSent("readOnly");
        return notSent("mailNotRunning");
      }),
    );
    const name = packageName(input.sendId, uuid);
    const importedPath = yield* handToMail(name, mbox);

    yield* setState({ _tag: "sending" });
    yield* keepMailInvisible;
    const recipients = draftRecipients(draft);
    const sendScript = redirectAndSendScript({
      importedPath: importedPath,
      accountId: draft.accountId,
      sender: draft.fromAddress,
      to: recipientAddresses(recipients.to),
      cc: recipientAddresses(recipients.cc),
      bcc: recipientAddresses(recipients.bcc),
    });
    const reply = yield* scripting
      .run(sendScript, { timeoutMillis: SEND_SCRIPT_TIMEOUT_MILLIS })
      .pipe(
        Effect.mapError((error) => {
          const reason = senderRejected(error) ? "rejectedByMail" : sendFailureFor(error);
          return new SendStopped({ reason, mayHaveSent: sendScriptMayHaveSent(error) });
        }),
        Effect.tapError((stopped) =>
          Effect.logWarning(
            `Mail did not send: ${stopped.reason}${stopped.mayHaveSent ? ", and it may have gone out" : ""}.`,
          ),
        ),
      );
    if (!reply.startsWith("true")) return yield* notSent("rejectedByMail");
    const sentKey = messageIdKey(messageId);
    yield* setState({
      _tag: "accepted",
      acceptedAt: DateTime.formatIso(yield* DateTime.now),
      messageKey: sentKey,
    });

    yield* runScript(deleteImportedScript(importedPath)).pipe(
      Effect.catch((stopped) =>
        Effect.logWarning(`Could not delete the imported copy: ${stopped.reason}.`),
      ),
    );
    return sentKey;
  });

  /** Deletes the draft Mail autosaved from the redirect, which an Exchange account keeps. */
  const deleteAutosavedDrafts = Effect.fn("SendPipelineReal.deleteAutosavedDrafts")(function* (
    accountId: AccountId,
    messageKey: MessageKey,
  ) {
    const mailboxes = yield* store.listMailboxes;
    const drafts = mailboxes.find(
      (mailbox) => mailbox.accountId === accountId && mailbox.role === "drafts",
    );
    if (drafts === undefined) return;
    const script = deleteAutosavedDraftsScript({
      drafts: { accountId, path: drafts.path, isLocal: false },
      messageId: messageKey,
    });
    const deleted = yield* scripting.run(script, { timeoutMillis: SEND_SCRIPT_TIMEOUT_MILLIS });
    yield* Effect.logInfo(`Deleted ${deleted} draft(s) Mail autosaved from the sent message.`);
  });

  /** Waits, outside the send lock, for the accepted message's copy in the account's Sent mail. */
  const confirmDelivery = Effect.fn("SendPipelineReal.confirmDelivery")(function* (
    input: SendMessageInput,
    messageKey: MessageKey,
    acceptedAt: string,
    setState: (state: SendState) => Effect.Effect<void>,
  ) {
    const startedWaiting = yield* Clock.currentTimeMillis;
    const sentCopy = yield* waitForStoreMatch(
      findSentCopy(input.draft.accountId, messageKey),
      deliveryTimeoutMillis,
      DELIVERY_FALLBACK_INTERVAL,
    );
    const waited = (yield* Clock.currentTimeMillis) - startedWaiting;
    if (Option.isNone(sentCopy)) {
      yield* Effect.logWarning(
        `Mail accepted a message but its Sent copy did not appear in ${waited} ms.`,
      );
      yield* setState({ _tag: "unconfirmed", acceptedAt });
    } else {
      yield* Effect.logInfo(`The sent copy appeared ${waited} ms after Mail accepted the message.`);
      yield* setState({
        _tag: "delivered",
        deliveredAt: DateTime.formatIso(yield* DateTime.now),
        messageKey,
      });
    }
    const sinceAccepted = (yield* Clock.currentTimeMillis) - startedWaiting;
    if (sinceAccepted < AUTOSAVED_DRAFT_WAIT_MILLIS) {
      yield* Effect.sleep(AUTOSAVED_DRAFT_WAIT_MILLIS - sinceAccepted);
    }
    yield* deleteAutosavedDrafts(input.draft.accountId, messageKey).pipe(
      Effect.catch((error) =>
        Effect.logWarning(`Could not delete Mail's autosaved draft: ${error.message}.`),
      ),
    );
  });

  const runSend = (
    input: SendMessageInput,
    fromName: string | null,
    status: SubscriptionRef.SubscriptionRef<SendStatus>,
  ) => {
    const setState = (state: SendState) =>
      statusAt(input.sendId, state).pipe(
        Effect.flatMap((next) => SubscriptionRef.set(status, next)),
      );
    const failWith = (stopped: SendStopped) =>
      setState(
        stopped.mayHaveSent
          ? { _tag: "uncertain", reason: stopped.reason }
          : { _tag: "failed", reason: stopped.reason },
      );
    const handedOver = handOver(input, fromName, setState).pipe(
      Effect.catchDefect((defect) =>
        Effect.gen(function* () {
          yield* Effect.logError("The send pipeline failed unexpectedly.", defect);
          const reached = (yield* SubscriptionRef.get(status)).state._tag;
          const mayHaveSent = reached === "sending" || reached === "accepted";
          return yield* new SendStopped({ reason: "rejectedByMail", mayHaveSent });
        }),
      ),
      oneAtATime.withPermits(1),
    );
    return sendActivity.around(
      Effect.gen(function* () {
        const messageKey = yield* handedOver;
        const current = yield* SubscriptionRef.get(status);
        const acceptedAt =
          current.state._tag === "accepted" ? current.state.acceptedAt : current.updatedAt;
        yield* confirmDelivery(input, messageKey, acceptedAt, setState);
      }).pipe(Effect.catch(failWith)),
    );
  };

  const submit = Effect.fn("SendPipelineReal.submit")(function* (input: SendMessageInput) {
    const existing = (yield* Ref.get(sends)).get(input.sendId);
    if (existing !== undefined) return yield* SubscriptionRef.get(existing);
    if (scripting.readOnly)
      return yield* new MailControllerUnavailableError({ reason: "readOnly" });
    const accounts = yield* validateDraft(input.draft);
    const initial = yield* statusAt(input.sendId, { _tag: "queued" });
    const created = yield* SubscriptionRef.make(initial);
    const winner = yield* Ref.modify(sends, (current) => {
      const already = current.get(input.sendId);
      if (already !== undefined) return [already, current] as const;
      return [created, new Map(current).set(input.sendId, created)] as const;
    });
    if (winner !== created) return yield* SubscriptionRef.get(winner);
    const fromName = senderNameFor(accounts, input.draft);
    yield* runSend(input, fromName, created).pipe(Effect.forkIn(layerScope));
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
