// @effect-diagnostics nodeBuiltinImport:off -- Send ids are random bytes from Node's crypto.
import * as NodeCrypto from "node:crypto";

import {
  LocalAccessError,
  LocalCaller,
  LOCAL_SEND_KEY_HOURS,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MAX_IDENTITY_HISTORY_ADDRESSES,
  SendId,
  type Account,
  type AccountId,
  type Address,
  type CorrespondentHistory,
  type Draft,
  type DraftInvalidError,
  type DraftAttachment,
  type LocalConnectionId,
  type LocalSend,
  type LocalSendInput,
  type LocalSendState,
  type LocalSendStatusInput,
  type MailControllerUnavailableError,
  type MessageDetail,
  type ReplyContext,
  type SendFailureReason,
  type SendState,
  type SendStatus,
  type SignaturesResult,
} from "@maildust/contracts";
import { identityVerdict } from "@maildust/shared/identityGuard";
import {
  escapeHtml,
  isValidAddress,
  quoteFor,
  replyContextFor,
  replyRecipients,
  replySender,
  replySubject,
  sameAddress,
  sentBodies,
  textToHtml,
  type SenderChoice,
} from "@maildust/shared/replyDraft";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as IdentityHistory from "../identity/IdentityHistory.ts";
import * as SendPipeline from "../send/SendPipeline.ts";
import * as MailSignatures from "../signatures/MailSignatures.ts";
import * as MailStore from "../store/MailStore.ts";
import { makeLocalComposing } from "./localComposing.ts";
import { formatAddress, invalid, parseAddressList } from "./localScope.ts";
import { mailText } from "./mailText.ts";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const KEPT_SENDS = 500;
const KEY_WINDOW_MILLIS = LOCAL_SEND_KEY_HOURS * 60 * 60 * 1000;
const SETTLE_WAIT = Duration.seconds(60);

const FAILURE_WORDS: Record<SendFailureReason, string> = {
  mailNotRunning: "Mail was not running",
  automationDenied: "Maildust may not control Mail",
  importFailed: "Mail could not take the message",
  rejectedByMail: "Mail refused it",
  timedOut: "Mail did not answer in time",
  readOnly: "Maildust is set to never send",
  lostTrack: "Maildust lost track of it",
};

interface Preview {
  readonly from: string;
  readonly to: ReadonlyArray<string>;
  readonly cc?: ReadonlyArray<string>;
  readonly bcc?: ReadonlyArray<string>;
  readonly subject: string;
  readonly attachments?: ReadonlyArray<string>;
}

interface KnownSend {
  readonly sendId: SendId;
  readonly connectionId: LocalConnectionId;
  readonly accountId: AccountId;
  readonly preview: Preview;
  readonly fingerprint: string;
  readonly key: string | null;
  readonly startedAt: number;
  /** Settles once Mail's pipeline has taken the send or refused it. */
  readonly submitted: Deferred.Deferred<
    SendStatus,
    DraftInvalidError | MailControllerUnavailableError
  >;
}

function sendFingerprint(input: LocalSendInput): string {
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify({
        kind: input.kind,
        conversation: input.conversation ?? null,
        message: input.message ?? null,
        from: input.from ?? null,
        to: input.to ?? null,
        cc: input.cc ?? null,
        bcc: input.bcc ?? null,
        subject: input.subject ?? null,
        body: input.body ?? null,
        format: input.format ?? "plain",
        attachments: input.attachments ?? null,
      }),
    )
    .digest("hex");
}

function idempotencyMismatchError() {
  return invalid(
    "That idempotency key was already used for a different message.",
    "Use a new idempotencyKey for a new message, or retry with the exact same message.",
  );
}

function newSendHandle(): string {
  const bytes = NodeCrypto.randomBytes(10);
  return `s${[...bytes].map((byte) => BASE32[byte % 32]).join("")}`;
}

function stateOf(state: SendState): {
  readonly state: LocalSendState;
  readonly reason: SendFailureReason | null;
} {
  switch (state._tag) {
    case "queued":
    case "building":
    case "handingToMail":
    case "sending":
      return { state: "sending", reason: null };
    case "accepted":
    case "delivered":
    case "unconfirmed":
      return { state: state._tag, reason: null };
    case "failed":
    case "uncertain":
      return { state: state._tag, reason: state.reason };
  }
}

/** One sentence on where a send is, and what to do when it matters. */
function explain(state: LocalSendState, reason: SendFailureReason | null): string {
  const why = reason === null ? "" : `: ${FAILURE_WORDS[reason]}`;
  switch (state) {
    case "wouldSend":
      return "Dry run only; nothing was sent.";
    case "sending":
      return "Maildust is still handing it to Mail. Ask sendStatus how it went.";
    case "accepted":
      return "Mail accepted it and is sending it.";
    case "delivered":
      return "It went out; its copy is in Sent.";
    case "unconfirmed":
      return "Mail accepted it, but its copy has not shown up in Sent. It most likely went out; check Sent before sending it again.";
    case "failed":
      return `It did not go out${why}. Sending it again is safe.`;
    case "uncertain":
      return `It may have gone out${why}. Do not send it again until the owner has checked Sent.`;
  }
}

function isSettled(state: SendState): boolean {
  return (
    state._tag !== "queued" &&
    state._tag !== "building" &&
    state._tag !== "handingToMail" &&
    state._tag !== "sending"
  );
}

function signatureOf(
  loaded: SignaturesResult,
  accountId: string,
): { readonly html: string; readonly text: string } | null {
  const choice = loaded.accounts.find((entry) => entry.accountId === accountId);
  const id = choice?.selectedId ?? null;
  if (id === null) return null;
  return loaded.signatures.find((signature) => signature.id === id) ?? null;
}

function withAdded(
  current: ReadonlyArray<Address>,
  added: ReadonlyArray<Address>,
): ReadonlyArray<Address> {
  const known = new Set(current.map((address) => address.address.toLowerCase()));
  const extra = added.filter((address) => !known.has(address.address.toLowerCase()));
  return [...current, ...extra];
}

async function renderMarkdown(body: string): Promise<string> {
  const { Marked } = await import("marked");
  const markdown = new Marked({
    gfm: true,
    breaks: true,
    renderer: { html: (token) => escapeHtml(token.text) },
  });
  return markdown.parse(body, { async: false });
}

/** The writer's words as sent: Markdown rendered with any raw HTML shown as text, or plain text. */
const ownBody = Effect.fn("LocalAccess.ownBody")(function* (
  body: string,
  format: "plain" | "markdown",
): Effect.fn.Return<{ readonly html: string; readonly text: string }> {
  if (body === "") return { html: "", text: "" };
  if (format === "plain") return { html: textToHtml(body), text: body };
  const html = yield* Effect.promise(() => renderMarkdown(body));
  return { html, text: body };
});

/**
 * Sends for local connections with the `send` group, built the way the app builds the owner's
 * own replies. Sends and their keys are remembered while the app runs.
 */
export const makeLocalSending = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const pipeline = yield* SendPipeline.SendPipeline;
  const signatures = yield* MailSignatures.MailSignatures;
  const identities = yield* IdentityHistory.IdentityHistory;
  const composing = yield* makeLocalComposing;
  const sends = new Map<string, KnownSend>();
  const byKey = new Map<string, string>();

  const forget = (handle: string, send: KnownSend) => {
    sends.delete(handle);
    if (send.key !== null && byKey.get(send.key) === handle) byKey.delete(send.key);
  };

  /** Keeps the newest sends, and every send whose key is still in its window. */
  const remember = (handle: string, send: KnownSend) => {
    sends.set(handle, send);
    if (send.key !== null) byKey.set(send.key, handle);
    for (const [oldest, entry] of sends) {
      if (sends.size <= KEPT_SENDS || oldest === handle) break;
      const keyInWindow =
        entry.key !== null && send.startedAt - entry.startedAt < KEY_WINDOW_MILLIS;
      if (!keyInWindow) forget(oldest, entry);
    }
  };

  const currentState = Effect.fn("LocalAccess.currentSendState")(function* (sendId: SendId) {
    const head = yield* pipeline.statusChanges(sendId).pipe(Stream.runHead);
    return Option.match(head, {
      onNone: () => ({ state: "sending" as const, reason: null }),
      onSome: (status) => stateOf(status.state),
    });
  });

  const historyOf = Effect.fn("LocalAccess.historyOf")(function* (
    addresses: ReadonlyArray<Address>,
  ) {
    const found: Array<CorrespondentHistory> = [];
    for (let start = 0; start < addresses.length; start += MAX_IDENTITY_HISTORY_ADDRESSES) {
      const batch = addresses.slice(start, start + MAX_IDENTITY_HISTORY_ADDRESSES);
      const history = yield* identities.history({
        addresses: batch.map((address) => address.address),
      });
      found.push(...history.correspondents);
    }
    return found;
  });

  /**
   * Who a new message goes from when the caller does not say: the address the owner's composer
   * would move to for these recipients, when this connection may use it.
   */
  const usualSender = Effect.fn("LocalAccess.usualSender")(function* (
    fallback: SenderChoice,
    to: ReadonlyArray<Address>,
    cc: ReadonlyArray<Address>,
    allowed: ReadonlyArray<Account>,
  ) {
    const history = yield* historyOf([...to, ...cc]);
    const { suggested } = identityVerdict({ fromAddress: fallback.fromAddress, to, cc }, history);
    if (suggested === null) return fallback;
    const account = allowed.find((candidate) => candidate.id === suggested.accountId);
    const identity = account?.identities.find((candidate) =>
      sameAddress(candidate.address, suggested.address),
    );
    if (account === undefined || identity === undefined) return fallback;
    const usual: SenderChoice = { accountId: account.id, fromAddress: identity.address };
    return usual;
  });

  /** Recipients the owner has never exchanged mail with and who are not on the answered message. */
  const strangers = Effect.fn("LocalAccess.strangers")(function* (
    recipients: ReadonlyArray<Address>,
    answered: MessageDetail | null,
  ) {
    const onThread =
      answered === null
        ? []
        : [
            answered.summary.from,
            ...answered.to,
            ...answered.cc,
            ...answered.bcc,
            ...answered.replyTo,
          ];
    const others = recipients.filter(
      (recipient) => !onThread.some((address) => sameAddress(address.address, recipient.address)),
    );
    const history = yield* historyOf(others);
    return history
      .filter((correspondent) => correspondent.identities.length === 0)
      .map((correspondent) => correspondent.address);
  });

  const forwardedFiles = Effect.fn("LocalAccess.forwardedFiles")(function* (detail: MessageDetail) {
    const files: Array<DraftAttachment> = [];
    const ref = {
      id: detail.summary.id,
      key: detail.summary.key,
      mailboxId: detail.summary.mailboxId,
    };
    for (const attachment of detail.attachments) {
      if (attachment.isInline) continue;
      if (!attachment.isDownloaded) {
        return yield* new LocalAccessError({
          code: "unavailable",
          detail: "An attachment of the message to forward has not been downloaded by Apple Mail.",
          next: "Try again once Mail has downloaded it; opening the message in Maildust asks for it.",
        });
      }
      const content = yield* store.getAttachment(ref, attachment.id);
      files.push({ fileName: content.fileName, mimeType: content.mimeType, data: content.data });
    }
    return files;
  });

  /** The message as it would go out, and who could see it. */
  const build = Effect.fn("LocalAccess.buildSend")(function* (input: LocalSendInput) {
    const caller = yield* LocalCaller;
    yield* composing.checkKind(input);
    const accounts = yield* store.listAccounts;
    const allowed = accounts.filter((account) => caller.accountIds.includes(account.id));
    const own = accounts.flatMap((account) =>
      account.identities.map((identity) => identity.address),
    );
    let sender: SenderChoice | null;
    let to: ReadonlyArray<Address> = [];
    let cc: ReadonlyArray<Address> = [];
    let subject = input.subject ?? "";
    let replyContext: ReplyContext | null = null;
    let quote: { readonly html: string; readonly text: string } | null = null;
    let answered: MessageDetail | null = null;
    let carried: ReadonlyArray<DraftAttachment> = [];
    if (input.kind === "new") {
      sender = yield* composing.senderFor(input.from, "serverChooses");
    } else {
      const { message } = yield* composing.answeredMessage(input);
      const detail = yield* store.getMessageDetail({
        id: message.id,
        key: message.key,
        mailboxId: message.mailboxId,
      });
      if (!detail.body.isDownloaded) {
        return yield* new LocalAccessError({
          code: "unavailable",
          detail: "Apple Mail has not downloaded this message yet, so it cannot be answered.",
          next: "Try again once Mail has downloaded it; opening the message in Maildust asks for it.",
        });
      }
      answered = detail;
      sender = replySender(detail, allowed);
      const picked = replyRecipients(input.kind, detail, own);
      to = picked.to;
      cc = picked.cc;
      subject = replySubject(input.kind, detail);
      replyContext = replyContextFor(input.kind, detail);
      const originalText = detail.body.text ?? mailText(detail.body, true);
      const originalHtml = detail.body.html ?? textToHtml(originalText);
      quote = quoteFor(input.kind, detail, { html: originalHtml, text: originalText }, null);
      if (input.kind === "forward") carried = yield* forwardedFiles(detail);
    }
    if (sender === null) {
      return yield* invalid(
        "This connection may not use an account with a sending address.",
        "Ask the owner to allow an account for this connection.",
      );
    }
    to = withAdded(to, yield* parseAddressList(input.to));
    cc = withAdded(cc, yield* parseAddressList(input.cc));
    const bcc = withAdded([], yield* parseAddressList(input.bcc));
    if (input.kind === "new" && input.from === undefined) {
      sender = yield* usualSender(sender, to, cc, allowed);
    }
    const recipients = [...to, ...cc, ...bcc];
    if (recipients.length === 0) {
      return yield* invalid("The message has nobody to go to.", "Give at least one address in to.");
    }
    const malformed = recipients.find((recipient) => !isValidAddress(recipient.address));
    if (malformed !== undefined) {
      return yield* invalid(`${malformed.address} is not an email address.`, "Fix the address.");
    }
    if (caller.sendTo === "known") {
      const unknown = yield* strangers(recipients, answered);
      if (unknown.length > 0) {
        return yield* new LocalAccessError({
          code: "notPermitted",
          detail: `This connection may only send to people the owner has exchanged mail with, and ${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} new.`,
          next: "Draft it for the owner instead, or ask the owner to let this connection send to anyone.",
        });
      }
    }
    const files = yield* composing.attachmentsFrom(input.attachments ?? []);
    const attachments = [...carried, ...files];
    const total = attachments.reduce((sum, attachment) => sum + attachment.data.byteLength, 0);
    if (total > MAX_DRAFT_ATTACHMENT_BYTES) {
      return yield* invalid(
        "The attachments together are larger than Mail takes in one message, 20 MB.",
        "Attach fewer or smaller files.",
      );
    }
    const loaded = yield* signatures.list;
    const written = yield* ownBody(input.body ?? "", input.format ?? "plain");
    const bodies = sentBodies(written, signatureOf(loaded, sender.accountId), quote);
    const draft: Draft = {
      accountId: sender.accountId,
      fromAddress: sender.fromAddress,
      to,
      cc,
      bcc,
      subject,
      html: bodies.html,
      text: bodies.text,
      attachments,
      replyContext,
    };
    const preview: Preview = {
      from: sender.fromAddress,
      to: to.map(formatAddress),
      ...(cc.length === 0 ? {} : { cc: cc.map(formatAddress) }),
      ...(bcc.length === 0 ? {} : { bcc: bcc.map(formatAddress) }),
      subject,
      ...(attachments.length === 0
        ? {}
        : { attachments: attachments.map((attachment) => attachment.fileName) }),
    };
    return { draft, preview };
  });

  /** The send made with this key in its window, if there is one. */
  const earlierWithKey = (key: string | null, now: number) => {
    if (key === null) return undefined;
    const handle = byKey.get(key);
    if (handle === undefined) return undefined;
    const earlier = sends.get(handle);
    if (earlier === undefined || now - earlier.startedAt >= KEY_WINDOW_MILLIS) return undefined;
    return { handle, earlier };
  };

  const repeatOf = Effect.fn("LocalAccess.repeatedSend")(function* (
    handle: string,
    earlier: KnownSend,
  ) {
    const caller = yield* LocalCaller;
    if (!caller.accountIds.includes(earlier.accountId)) {
      return yield* new LocalAccessError({
        code: "notPermitted",
        detail:
          "This key was already used for a send from an account this connection may no longer use, so nothing was sent.",
        next: "Ask the owner to check Sent.",
      });
    }
    yield* Deferred.await(earlier.submitted);
    const current = yield* currentState(earlier.sendId);
    const repeated: LocalSend = {
      send: handle,
      state: current.state,
      ...earlier.preview,
      detail: `This key was already used, so nothing new was sent. ${explain(current.state, current.reason)}`,
    };
    return repeated;
  });

  const send = Effect.fn("LocalAccess.send")(function* (input: LocalSendInput) {
    const caller = yield* LocalCaller;
    if (input.idempotencyKey !== undefined && input.idempotencyKey.trim() === "") {
      return yield* invalid(
        "idempotencyKey cannot be blank.",
        "Pass a non-empty unique key, or omit idempotencyKey.",
      );
    }
    if (input.dryRun === true) {
      const { draft, preview } = yield* build(input);
      const dry: LocalSend = {
        dryRun: true,
        state: "wouldSend",
        ...preview,
        text: draft.text,
        detail: explain("wouldSend", null),
      };
      return dry;
    }
    const key = input.idempotencyKey === undefined ? null : `${caller.id}:${input.idempotencyKey}`;
    const fingerprint = sendFingerprint(input);
    const before = earlierWithKey(key, yield* Clock.currentTimeMillis);
    if (before !== undefined) {
      if (before.earlier.fingerprint !== fingerprint) return yield* idempotencyMismatchError();
      return yield* repeatOf(before.handle, before.earlier);
    }
    const { draft, preview } = yield* build(input);
    const now = yield* Clock.currentTimeMillis;
    const handle = newSendHandle();
    const sendId = SendId.make(NodeCrypto.randomUUID());
    const reserve = Effect.sync(() => {
      const raced = earlierWithKey(key, now);
      if (raced !== undefined) return { _tag: "raced" as const, ...raced };
      const known: KnownSend = {
        sendId,
        connectionId: caller.id,
        accountId: draft.accountId,
        preview,
        fingerprint,
        key,
        startedAt: now,
        submitted: Deferred.makeUnsafe(),
      };
      remember(handle, known);
      return { _tag: "reserved" as const, known };
    });
    const submission = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const reserved = yield* reserve;
        if (reserved._tag === "raced") return reserved;
        const exit = yield* Effect.exit(pipeline.submit({ sendId, draft }));
        yield* Deferred.done(reserved.known.submitted, exit);
        if (Exit.isFailure(exit)) forget(handle, reserved.known);
        return { _tag: "submitted" as const, exit };
      }),
    );
    if (submission._tag === "raced") {
      if (submission.earlier.fingerprint !== fingerprint) return yield* idempotencyMismatchError();
      return yield* repeatOf(submission.handle, submission.earlier);
    }
    if (Exit.isFailure(submission.exit)) return yield* Effect.failCause(submission.exit.cause);
    const settled = yield* pipeline.statusChanges(sendId).pipe(
      Stream.filter((status) => isSettled(status.state)),
      Stream.runHead,
      Effect.timeoutOption(SETTLE_WAIT),
      Effect.catchTag("SendNotFoundError", () => Effect.succeedNone),
    );
    const reached = Option.flatten(settled);
    const current = Option.match(reached, {
      onNone: () => ({ state: "sending" as const, reason: null }),
      onSome: (status) => stateOf(status.state),
    });
    const result: LocalSend = {
      send: handle,
      state: current.state,
      ...preview,
      detail: explain(current.state, current.reason),
    };
    return result;
  });

  const status = Effect.fn("LocalAccess.sendStatus")(function* (input: LocalSendStatusInput) {
    const caller = yield* LocalCaller;
    const known = sends.get(input.send);
    if (
      known === undefined ||
      known.connectionId !== caller.id ||
      !caller.accountIds.includes(known.accountId)
    ) {
      return yield* new LocalAccessError({
        code: "notFound",
        detail: "No such send id.",
        next: "Send ids last until the app restarts; check Sent for anything older.",
      });
    }
    const current = yield* currentState(known.sendId).pipe(
      Effect.catchTag("SendNotFoundError", () =>
        Effect.fail(
          new LocalAccessError({
            code: "notFound",
            detail: "Maildust no longer knows this send.",
            next: "Check Sent before sending it again.",
          }),
        ),
      ),
    );
    return {
      send: input.send,
      state: current.state,
      detail: explain(current.state, current.reason),
    };
  });

  return { send, status };
});
