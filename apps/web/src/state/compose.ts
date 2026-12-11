import {
  DraftInvalidError,
  MAIL_METHODS,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MailControllerUnavailableError,
  ScheduledSendRefusedError,
  SendId,
  SendNotFoundError,
  type Account,
  type AccountId,
  type Address,
  type ConversationId,
  type ConversationSummary,
  type Draft,
  type IsoDateTime,
  type MessageDetail,
  type MessageKey,
  type MessageSummary,
  type ReplyKind,
  type ScheduledComposerState,
  type ScheduledSend,
  type SendFailureReason,
  type SendMessageInput,
  type SendState,
  type SendStatus,
} from "@maildust/contracts";
import {
  quoteFor,
  replyContextFor,
  replyRecipients,
  replySender,
  replySubject,
  sentBodies,
  type SenderChoice as SharedSenderChoice,
} from "@maildust/shared/replyDraft";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { displayName, isValidAddress, shortName } from "../lib/addresses";
import { htmlToText, textToHtml } from "../lib/html";
import { parseMailtoLink } from "../lib/links";
import { longWakeTime } from "../lib/snoozeWords";
import { showToast } from "../lib/toasts";
import { readStored, writeStored } from "../lib/storage";
import { randomId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { actOnMessages, clearUndo, controllerProblemAtom, setUndo } from "./actions";
import { failureOf } from "./loadable";
import { accounts } from "./mailData";
import { fetchAttachment } from "./reader";
import { addScheduledOptimistic, cancelScheduledSend } from "./scheduledSends";
import { type ScopeKey, currentScopeAtom, locationOf, placeScopeKey, refOf } from "./scopes";
import { stepPastRows } from "./selection";
import { conversationsEmptiedBy, inInboxOnly } from "./sweep";
import { signatureFor } from "./signatures";

export interface ComposeAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly data: Uint8Array;
}

export interface QuotedOriginal {
  /** The first name of who wrote the message being answered, for the folded line. */
  readonly author?: string | undefined;
  /** Only the part the user selected is quoted, not the whole message. */
  readonly partial?: boolean;
  readonly header: string;
  readonly html: string;
  readonly text: string;
}

/**
 * Where a draft is. `scheduled` means it waits in Maildust's own outbox for its undo window to
 * pass: nothing has reached Mail, so undo puts it back exactly as it was. `sent` means Mail accepted it and only the confirmation from its Sent mailbox
 * is outstanding. `failed` means it definitely did not go out, so a retry is safe. `uncertain`
 * means it may have gone out, so it is never sent again from here.
 */
export type DraftStatus =
  | { readonly _tag: "editing" }
  | { readonly _tag: "scheduled"; readonly sendId: SendId; readonly sendAt: number }
  | { readonly _tag: "submitting"; readonly sendId: SendId }
  | { readonly _tag: "sending"; readonly sendId: SendId; readonly state: SendState }
  | { readonly _tag: "sent"; readonly sendId: SendId }
  | { readonly _tag: "failed"; readonly message: string }
  | { readonly _tag: "uncertain"; readonly message: string };

export interface ComposeDraft {
  readonly id: string;
  readonly kind: "new" | ReplyKind;
  /** The conversation a reply or forward answers. */
  readonly conversationId: ConversationId | null;
  /** That conversation's list row when the reply began. */
  readonly conversationRow: ConversationSummary | null;
  /** The place or mailbox that row was seen in, so archiving it later acts on the same copy. */
  readonly conversationScope?: ScopeKey;
  readonly accountId: AccountId | null;
  readonly fromAddress: string | null;
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
  readonly showCcBcc: boolean;
  readonly subject: string;
  /** What the editor starts from when it opens. */
  readonly initialHtml: string;
  readonly html: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<ComposeAttachment>;
  readonly pendingAttachments: number;
  readonly replyContext: Draft["replyContext"];
  readonly quoted: QuotedOriginal | null;
  readonly status: DraftStatus;
  readonly createdAt: number;
  readonly updatedAt?: number;
  /** Durable id of the local agent draft request that created this draft, for idempotent replay. */
  readonly localRequestId?: string;
  /** Set once the user picks who it is from, so the app stops choosing for them. */
  readonly fromChosen?: boolean;
  /** Settle the conversation once Mail has the reply: replying is what settles it. */
  readonly settleOnSend?: boolean;
  /**
   * The conversation's inbox messages when the reply began: the only ones sending it may settle,
   * and only while nothing else of the conversation has reached an inbox since.
   */
  readonly inboxAtReply?: ReadonlyArray<MessageKey>;
  /** Set once a greeting was put in, so it is never put in twice. */
  readonly greeted?: boolean;
  /** When set, brings this conversation back to Inbox at this time if nobody replies. */
  readonly remindAt?: IsoDateTime | null;
}

export const draftsAtom = Atom.make<ReadonlyArray<ComposeDraft>>([]).pipe(Atom.keepAlive);
export const openDraftIdAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);
export const composeInstantAtom = Atom.make(false).pipe(Atom.keepAlive);

const isDraftInvalid = Schema.is(DraftInvalidError);
const isControllerUnavailable = Schema.is(MailControllerUnavailableError);
const isSendNotFound = Schema.is(SendNotFoundError);
const isScheduledRefused = Schema.is(ScheduledSendRefusedError);

const FOLLOW_ATTEMPTS = 5;
/** How long a sent message waits in the outbox, where undo is exact, before it goes to Mail. */
export const UNDO_SEND_MILLIS = 5_000;
const LAST_SENDER_KEY = "mailbridge:last-sender";
const FOLLOW_RETRY_MILLIS = 1_000;

export const SEND_FAILURE_MESSAGES: Record<SendFailureReason, string> = {
  mailNotRunning: "Apple Mail is not running. Open Mail and try again.",
  automationDenied:
    "Maildust is not allowed to control Apple Mail. Allow it in System Settings, Privacy & Security, Automation.",
  importFailed: "Mail could not take the message.",
  rejectedByMail: "Mail refused to send the message.",
  timedOut: "Mail did not respond in time.",
  readOnly: "Maildust is running read-only, so it does not send.",
  lostTrack: "Maildust lost track of this message while sending.",
};

export const MAY_HAVE_SENT_MESSAGE =
  "This message may already have gone out. Check Sent in Mail before writing it again.";

export function readDraft(id: string): ComposeDraft | undefined {
  return appAtomRegistry.get(draftsAtom).find((draft) => draft.id === id);
}

export function updateDraft(id: string, patch: Partial<ComposeDraft>) {
  const now = Date.now();
  appAtomRegistry.update(draftsAtom, (current) =>
    current.map((draft) => (draft.id === id ? { ...draft, ...patch, updatedAt: now } : draft)),
  );
}

export function updateDraftWith(
  id: string,
  change: (draft: ComposeDraft) => Partial<ComposeDraft>,
) {
  const now = Date.now();
  appAtomRegistry.update(draftsAtom, (current) =>
    current.map((draft) =>
      draft.id === id ? { ...draft, ...change(draft), updatedAt: now } : draft,
    ),
  );
}

function removeDraft(id: string) {
  appAtomRegistry.update(draftsAtom, (current) => current.filter((draft) => draft.id !== id));
  if (appAtomRegistry.get(openDraftIdAtom) === id) appAtomRegistry.set(openDraftIdAtom, null);
}

type SenderChoice = SharedSenderChoice;

function isSenderChoice(value: unknown): value is SenderChoice {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as SenderChoice).accountId === "string" &&
    typeof (value as SenderChoice).fromAddress === "string"
  );
}

function allAccounts(): ReadonlyArray<Account> {
  return appAtomRegistry.get(accounts.atom).value ?? [];
}

function firstIdentityOf(account: Account | undefined): SenderChoice | null {
  const identity = account?.identities[0];
  if (account === undefined || identity === undefined) return null;
  return { accountId: account.id, fromAddress: identity.address };
}

/**
 * Who a new message is from: the account of the split the list shows, else the sender used last,
 * else the first account that can send.
 */
function defaultSender(): SenderChoice | null {
  const everyAccount = allAccounts();
  const location = locationOf(appAtomRegistry.get(currentScopeAtom));
  if (location._tag === "place" && location.accountId !== null) {
    const fromSplit = firstIdentityOf(
      everyAccount.find((account) => account.id === location.accountId),
    );
    if (fromSplit !== null) return fromSplit;
  }
  const last = readStored<SenderChoice | null>(LAST_SENDER_KEY, null, isSenderChoice);
  const lastStillThere =
    last !== null &&
    everyAccount.some(
      (account) =>
        account.id === last.accountId &&
        account.identities.some((identity) => identity.address === last.fromAddress),
    );
  if (lastStillThere) return last;
  return firstIdentityOf(everyAccount.find((account) => account.identities.length > 0));
}

export function chooseSender(draftId: string, accountId: AccountId, fromAddress: string) {
  updateDraft(draftId, { accountId, fromAddress, fromChosen: true });
}

/** Changes who a draft is from on the app's own judgement, until the user picks one. */
export function suggestSender(draftId: string, accountId: AccountId, fromAddress: string) {
  const draft = readDraft(draftId);
  if (draft === undefined || draft.fromChosen === true) return;
  if (draft.accountId === accountId && draft.fromAddress === fromAddress) return;
  updateDraft(draftId, { accountId, fromAddress });
}

function blankDraft(): ComposeDraft {
  const sender = defaultSender();
  return {
    id: randomId(),
    kind: "new",
    conversationId: null,
    conversationRow: null,
    accountId: sender?.accountId ?? null,
    fromAddress: sender?.fromAddress ?? null,
    to: [],
    cc: [],
    bcc: [],
    showCcBcc: false,
    subject: "",
    initialHtml: "",
    html: "",
    text: "",
    attachments: [],
    pendingAttachments: 0,
    replyContext: null,
    quoted: null,
    status: { _tag: "editing" },
    createdAt: Date.now(),
  };
}

function stageDraft(draft: ComposeDraft, open: boolean, instant = false) {
  appAtomRegistry.update(draftsAtom, (current) => [...current, draft]);
  if (open) showInComposer(draft.id, instant);
}

function openDraft(draft: ComposeDraft, instant = false) {
  stageDraft(draft, true, instant);
}

/**
 * Asks the composer to put the cursor where typing should go, and to take any text typed before
 * it opened. Each request has a new serial so the same draft can ask again.
 */
export const composerFocusAtom = Atom.make<{ readonly draftId: string; readonly serial: number }>({
  draftId: "",
  serial: 0,
}).pipe(Atom.keepAlive);

function showInComposer(draftId: string, instant = false) {
  appAtomRegistry.set(composeInstantAtom, instant);
  appAtomRegistry.set(openDraftIdAtom, draftId);
  appAtomRegistry.update(composerFocusAtom, (current) => ({ draftId, serial: current.serial + 1 }));
}

/** The reply or forward being written to a conversation, if there is one. */
export function replyDraftFor(
  drafts: ReadonlyArray<ComposeDraft>,
  conversationId: ConversationId,
): ComposeDraft | undefined {
  return drafts.find(
    (draft) =>
      draft.conversationId === conversationId &&
      (draft.status._tag === "editing" ||
        draft.status._tag === "failed" ||
        draft.status._tag === "uncertain"),
  );
}

/** What a new message can start with: from a mail link, files, or a local connection. */
export interface MessagePrefill {
  readonly to?: ReadonlyArray<Address>;
  readonly cc?: ReadonlyArray<Address>;
  readonly bcc?: ReadonlyArray<Address>;
  readonly subject?: string;
  readonly body?: string;
  readonly attachments?: ReadonlyArray<ComposeAttachment>;
  readonly localRequestId?: string;
  readonly open?: boolean;
}

/** Creates a new message filled in with what it starts from, opens it unless `open` is false, and returns its id. */
export function startMessageWith(prefill: MessagePrefill): string {
  const cc = prefill.cc ?? [];
  const bcc = prefill.bcc ?? [];
  const body = prefill.body ?? "";
  const html = body === "" ? "" : textToHtml(body);
  const draft: ComposeDraft = {
    ...blankDraft(),
    to: prefill.to ?? [],
    cc,
    bcc,
    showCcBcc: cc.length + bcc.length > 0,
    subject: prefill.subject ?? "",
    initialHtml: html,
    html,
    text: body,
    attachments: prefill.attachments ?? [],
    ...(prefill.localRequestId === undefined ? {} : { localRequestId: prefill.localRequestId }),
  };
  stageDraft(draft, prefill.open !== false);
  return draft.id;
}

/** Starts a message from a `mailto:` link, such as one clicked in an email. */
export function startMessageFromLink(href: string) {
  const prefill = parseMailtoLink(href);
  if (prefill === null) return;
  startMessageWith(prefill);
}

export function startNewMessage(instant = false) {
  const unsent = appAtomRegistry
    .get(draftsAtom)
    .find(
      (draft) => draft.kind === "new" && draft.status._tag === "editing" && isDraftEmpty(draft),
    );
  if (unsent !== undefined) {
    showInComposer(unsent.id, instant);
    return;
  }
  openDraft(blankDraft(), instant);
}

/** Shows a draft in the composer. One waiting in its undo window is taken back out first. */
export function reopenDraft(id: string) {
  const draft = readDraft(id);
  if (draft === undefined) return;
  if (draft.status._tag === "scheduled") {
    undoSend(id);
    return;
  }
  showInComposer(id);
}

/** Closes the composer and keeps the draft, unless nothing was written in it. */
export function closeCompose() {
  const id = appAtomRegistry.get(openDraftIdAtom);
  appAtomRegistry.set(openDraftIdAtom, null);
  if (id === null) return;
  const draft = readDraft(id);
  if (draft !== undefined && draft.status._tag === "editing" && isDraftEmpty(draft)) {
    removeDraft(id);
  }
}

/** Throws a draft away. Undo brings it back as it was. */
export function discardDraft(id: string) {
  const draft = readDraft(id);
  if (draft === undefined) return;
  removeDraft(id);
  if (isDraftEmpty(draft)) return;
  const restore = () => {
    clearUndo(restore);
    dismissToast(`discard-${id}`);
    if (readDraft(id) !== undefined) return;
    appAtomRegistry.update(draftsAtom, (current) => [...current, draft]);
    showInComposer(id);
  };
  setUndo({ label: "Discard", run: restore });
  showToast({
    id: `discard-${id}`,
    title: "Draft discarded",
    action: { label: "Undo", run: restore },
  });
}

export function isDraftEmpty(draft: ComposeDraft): boolean {
  if (draft.pendingAttachments > 0) return false;
  if (draft.kind !== "new") {
    return draft.text.trim() === "" && draft.attachments.length === 0 && draft.kind !== "forward";
  }
  return (
    draft.to.length === 0 &&
    draft.cc.length === 0 &&
    draft.bcc.length === 0 &&
    draft.subject.trim() === "" &&
    draft.text.trim() === "" &&
    draft.attachments.length === 0
  );
}

function ownAddresses(): ReadonlyArray<string> {
  return allAccounts().flatMap((account) => account.identities.map((identity) => identity.address));
}

function originalBody(detail: MessageDetail): { readonly html: string; readonly text: string } {
  const text = detail.body.text ?? (detail.body.html === null ? "" : htmlToText(detail.body.html));
  const html = detail.body.html ?? textToHtml(text);
  return { html, text };
}

function quoteOf(kind: ReplyKind, detail: MessageDetail, selection: string | null): QuotedOriginal {
  const quote = quoteFor(kind, detail, originalBody(detail), selection);
  return { ...quote, author: shortName(detail.summary.from) };
}

/**
 * Opens the composer on a reply, reply all or forward, threaded with the message's headers, and
 * returns its id. A reply already being written to that conversation is shown instead.
 */
export function startReply(
  kind: ReplyKind,
  detail: MessageDetail,
  row: ConversationSummary | null,
  options: {
    /** Text selected in the message, to quote instead of all of it. */
    readonly selection?: string | null;
    /** The place or mailbox the row was seen in, when the screen may have moved on since. */
    readonly scopeKey?: ScopeKey;
    /**
     * The conversation's inbox messages as the page showed them when the reply was asked for, or
     * null when the page had none loaded; sending then settles nothing.
     */
    readonly inboxAtReply?: ReadonlyArray<MessageKey> | null;
    readonly instant?: boolean;
    readonly open?: boolean;
    readonly localRequestId?: string;
  } = {},
): { readonly draftId: string; readonly alreadyWriting: boolean } {
  const { summary } = detail;
  const instant = options.instant === true;
  const open = options.open !== false;
  const existing = replyDraftFor(appAtomRegistry.get(draftsAtom), summary.conversationId);
  if (existing !== undefined) {
    if (open) showInComposer(existing.id, instant);
    return { draftId: existing.id, alreadyWriting: true };
  }
  const sender = replySender(detail, allAccounts());
  const { to, cc } = replyRecipients(kind, detail, ownAddresses());
  const draft: ComposeDraft = {
    ...blankDraft(),
    kind,
    conversationId: summary.conversationId,
    conversationRow: row,
    conversationScope: options.scopeKey ?? appAtomRegistry.get(currentScopeAtom),
    accountId: sender?.accountId ?? null,
    fromAddress: sender?.fromAddress ?? null,
    to,
    cc,
    showCcBcc: cc.length > 0,
    subject: replySubject(kind, detail),
    replyContext: replyContextFor(kind, detail),
    quoted: quoteOf(kind, detail, options.selection ?? null),
    ...(options.localRequestId === undefined ? {} : { localRequestId: options.localRequestId }),
    ...(kind === "forward" || options.inboxAtReply === undefined || options.inboxAtReply === null
      ? {}
      : { inboxAtReply: options.inboxAtReply }),
  };
  stageDraft(draft, open, instant);
  if (kind === "forward") void attachOriginalFiles(draft.id, detail);
  return { draftId: draft.id, alreadyWriting: false };
}

function readConversationInbox(
  conversationId: ConversationId,
): Promise<ReadonlyArray<MessageSummary> | null> {
  return runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.messagesConversation]({ conversationId }),
    ),
  ).then((exit) => (Exit.isFailure(exit) ? null : inInboxOnly(exit.value.messages)));
}

async function attachOriginalFiles(draftId: string, detail: MessageDetail) {
  const files = detail.attachments.filter(
    (attachment) => attachment.isDownloaded && !attachment.isInline,
  );
  const skipped = detail.attachments.filter((attachment) => !attachment.isDownloaded).length;
  if (files.length === 0 && skipped === 0) return;
  updateDraftWith(draftId, (draft) => ({
    pendingAttachments: draft.pendingAttachments + files.length,
  }));
  for (const file of files) {
    const exit = await fetchAttachment(refOf(detail.summary), file.id);
    updateDraftWith(draftId, (draft) => {
      const pendingAttachments = Math.max(0, draft.pendingAttachments - 1);
      if (Exit.isFailure(exit)) return { pendingAttachments };
      const attachment: ComposeAttachment = {
        id: randomId(),
        fileName: exit.value.fileName,
        mimeType: exit.value.mimeType,
        size: exit.value.data.byteLength,
        data: exit.value.data,
      };
      return { pendingAttachments, attachments: [...draft.attachments, attachment] };
    });
  }
  if (skipped > 0) {
    showToast({
      title: `${skipped === 1 ? "One attachment was" : `${skipped} attachments were`} left out`,
      description: "Apple Mail has not downloaded them yet.",
    });
  }
}

export async function addFilesToDraft(draftId: string, files: ReadonlyArray<File>) {
  if (files.length === 0) return;
  updateDraftWith(draftId, (draft) => ({
    pendingAttachments: draft.pendingAttachments + files.length,
  }));
  for (const file of files) {
    const data = new Uint8Array(await file.arrayBuffer());
    const attachment: ComposeAttachment = {
      id: randomId(),
      fileName: file.name,
      mimeType: file.type === "" ? "application/octet-stream" : file.type,
      size: data.byteLength,
      data,
    };
    updateDraftWith(draftId, (draft) => ({
      pendingAttachments: Math.max(0, draft.pendingAttachments - 1),
      attachments: [...draft.attachments, attachment],
    }));
  }
}

export function removeAttachment(draftId: string, attachmentId: string) {
  updateDraftWith(draftId, (draft) => ({
    attachments: draft.attachments.filter((attachment) => attachment.id !== attachmentId),
  }));
}

export function attachmentBytes(draft: ComposeDraft): number {
  return draft.attachments.reduce((total, attachment) => total + attachment.size, 0);
}

/** What stops a draft from being sent, in words for the compose window. */
export function draftProblem(draft: ComposeDraft): string | null {
  if (draft.accountId === null || draft.fromAddress === null)
    return "Choose an account to send from.";
  if (draft.to.length + draft.cc.length + draft.bcc.length === 0)
    return "Add at least one recipient.";
  const recipients = [...draft.to, ...draft.cc, ...draft.bcc];
  const invalid = recipients.find((recipient) => !isValidAddress(recipient.address));
  if (invalid !== undefined) return `“${invalid.address}” isn't a valid email address.`;
  if (draft.pendingAttachments > 0) return "Attachments are still being added.";
  if (attachmentBytes(draft) > MAX_DRAFT_ATTACHMENT_BYTES) {
    return "Attachments are larger than 20 MB in total.";
  }
  return null;
}

function buildDraft(draft: ComposeDraft): Draft | null {
  if (draft.accountId === null || draft.fromAddress === null) return null;
  const bodies = sentBodies(draft, signatureFor(draft.accountId), draft.quoted);
  return {
    accountId: draft.accountId,
    fromAddress: draft.fromAddress,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    html: bodies.html,
    text: bodies.text,
    attachments: draft.attachments.map((attachment) => ({
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      data: attachment.data,
    })),
    replyContext: draft.replyContext,
  };
}

function failDraft(id: string, message: string) {
  updateDraft(id, { status: { _tag: "failed", message } });
}

function announceSent(draft: ComposeDraft) {
  const description =
    draft.remindAt !== undefined && draft.remindAt !== null
      ? `Reminder if no reply, ${longWakeTime(new Date(draft.remindAt))}`
      : draft.subject;
  showToast({ title: "Message sent", description });
}

function finishAccepted(draftId: string, sendId: SendId) {
  const draft = readDraft(draftId);
  if (draft === undefined || draft.status._tag === "sent") return;
  updateDraft(draftId, { status: { _tag: "sent", sendId } });
  announceSent(draft);
}

function finishDelivered(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined) return;
  removeDraft(draftId);
  if (draft.status._tag !== "sent") announceSent(draft);
}

function finishUnconfirmed(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined) return;
  removeDraft(draftId);
  if (draft.status._tag !== "sent") announceSent(draft);
  showToast({
    title: "Sent, but not in Sent yet",
    description:
      "Mail took the message, but its copy has not reached Sent. If it doesn't arrive, look in Mail's Outbox.",
    timeout: 0,
  });
}

function finishFailed(draftId: string, message: string) {
  failDraft(draftId, message);
  showToast({
    title: "Message not sent",
    description: message,
    tone: "error",
    timeout: 0,
    action: { label: "Open draft", run: () => reopenDraft(draftId) },
  });
}

function finishUncertain(draftId: string, reason: string) {
  updateDraft(draftId, { status: { _tag: "uncertain", message: MAY_HAVE_SENT_MESSAGE } });
  showToast({
    title: "Message may have been sent",
    description: `${reason} ${MAY_HAVE_SENT_MESSAGE}`,
    tone: "error",
    timeout: 0,
    action: { label: "Open draft", run: () => reopenDraft(draftId) },
  });
}

function applySendStatus(draftId: string, status: SendStatus) {
  const state = status.state;
  switch (state._tag) {
    case "queued":
    case "building":
    case "handingToMail":
    case "sending":
      updateDraft(draftId, { status: { _tag: "sending", sendId: status.sendId, state } });
      return;
    case "accepted":
      void settleAfterSend(draftId);
      finishAccepted(draftId, status.sendId);
      return;
    case "delivered":
      void settleAfterSend(draftId);
      finishDelivered(draftId);
      return;
    case "unconfirmed":
      void settleAfterSend(draftId);
      finishUnconfirmed(draftId);
      return;
    case "failed":
      finishFailed(draftId, SEND_FAILURE_MESSAGES[state.reason]);
      return;
    case "uncertain":
      finishUncertain(draftId, SEND_FAILURE_MESSAGES[state.reason]);
      return;
  }
}

function isSettled(draftId: string): boolean {
  const draft = readDraft(draftId);
  if (draft === undefined) return true;
  const tag = draft.status._tag;
  return tag === "editing" || tag === "failed" || tag === "uncertain" || tag === "scheduled";
}

function waitMillis(millis: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, millis));
}

/**
 * Follows a send until it finishes, resubscribing when the socket drops. A server that no longer
 * knows the send restarted mid-way: what was accepted counts as sent, anything earlier may or may
 * not have gone out.
 */
async function followSend(draftId: string, sendId: SendId) {
  for (let attempt = 0; attempt < FOLLOW_ATTEMPTS; attempt += 1) {
    const exit = await runMail(
      Stream.runForEach(
        Stream.unwrap(
          MailClient.MailClient.useSync((client) =>
            client[MAIL_METHODS.sendSubscribeStatus]({ sendId }),
          ),
        ),
        (status) => Effect.sync(() => applySendStatus(draftId, status)),
      ),
    );
    if (readDraft(draftId) === undefined) return;
    const draft = readDraft(draftId);
    if (isSettled(draftId)) return;
    if (Exit.isSuccess(exit)) break;
    if (isSendNotFound(failureOf(exit))) {
      if (draft?.status._tag === "sent") finishDelivered(draftId);
      else finishUncertain(draftId, SEND_FAILURE_MESSAGES.lostTrack);
      return;
    }
    await waitMillis(FOLLOW_RETRY_MILLIS);
  }
  if (isSettled(draftId)) return;
  const draft = readDraft(draftId);
  if (draft?.status._tag === "sent") {
    finishDelivered(draftId);
    return;
  }
  finishUncertain(draftId, SEND_FAILURE_MESSAGES.lostTrack);
}

const scheduledTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** The undo step of each message still in its undo window, forgotten however the window ends. */
const scheduledUndos = new Map<string, () => void>();

function rememberSender(draft: ComposeDraft) {
  if (draft.accountId === null || draft.fromAddress === null) return;
  writeStored(LAST_SENDER_KEY, { accountId: draft.accountId, fromAddress: draft.fromAddress });
}

function closeIfOpen(draftId: string) {
  if (appAtomRegistry.get(openDraftIdAtom) === draftId) appAtomRegistry.set(openDraftIdAtom, null);
}

/**
 * Puts a finished draft in Maildust's outbox for the undo window. Nothing reaches Mail until
 * the window passes, so undo is exact. The outbox entry is saved first and keeps its send id, so
 * a quit or reload neither loses it nor lets it go out twice.
 */
export async function sendDraft(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined || draftProblem(draft) !== null) return;
  if (draft.status._tag !== "editing" && draft.status._tag !== "failed") return;
  const sendId = SendId.make(randomId());
  rememberSender(draft);
  updateDraft(draftId, {
    status: { _tag: "scheduled", sendId, sendAt: Date.now() + UNDO_SEND_MILLIS },
  });
  closeIfOpen(draftId);
  if ((await persistDrafts()) === "failed") {
    failDraft(draftId, "Couldn't save the message before sending, so it was not sent. Try again.");
    reopenDraft(draftId);
    return;
  }
  holdForUndo(draftId, sendId, UNDO_SEND_MILLIS);
}

function holdForUndo(draftId: string, sendId: SendId, millis: number) {
  const undo = () => {
    clearUndo(undo);
    undoSend(draftId);
  };
  clearTimeout(scheduledTimers.get(draftId));
  scheduledTimers.set(
    draftId,
    setTimeout(() => {
      scheduledTimers.delete(draftId);
      scheduledUndos.delete(draftId);
      clearUndo(undo);
      void handToMail(draftId, sendId);
    }, millis),
  );
  scheduledUndos.set(draftId, undo);
  setUndo({ label: "Sending", run: undo });
  showToast({
    id: `send-${draftId}`,
    title: "Sending…",
    timeout: millis,
    action: { label: "Undo", run: undo },
  });
}

/** Takes a message back out of the outbox while its undo window is open and reopens it. */
export function undoSend(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined || draft.status._tag !== "scheduled") return;
  clearTimeout(scheduledTimers.get(draftId));
  scheduledTimers.delete(draftId);
  const undo = scheduledUndos.get(draftId);
  if (undo !== undefined) clearUndo(undo);
  scheduledUndos.delete(draftId);
  dismissToast(`send-${draftId}`);
  updateDraft(draftId, { status: { _tag: "editing" } });
  reopenDraft(draftId);
}

let dismissToast: (id: string) => void = () => undefined;

export function setToastDismisser(dismiss: (id: string) => void) {
  dismissToast = dismiss;
}

function existingKeysOf(draft: ComposeDraft): ReadonlyArray<MessageKey> {
  const keys = new Set<MessageKey>();
  for (const member of draft.conversationRow?.members ?? []) keys.add(member.key);
  for (const key of draft.inboxAtReply ?? []) keys.add(key);
  if (draft.replyContext !== null) keys.add(draft.replyContext.original.key);
  return [...keys];
}

/**
 * Hands a message to the server once its undo window passed. The send id was fixed when it was
 * scheduled and is saved before the hand-over, so a retry or a restart never sends it twice.
 */
async function handToMail(draftId: string, sendId: SendId) {
  const draft = readDraft(draftId);
  if (draft === undefined || draft.status._tag !== "scheduled" || draft.status.sendId !== sendId) {
    return;
  }
  const built = buildDraft(draft);
  if (built === null) return;
  updateDraft(draftId, { status: { _tag: "submitting", sendId } });
  if ((await persistDrafts()) === "failed") {
    failDraft(draftId, "Couldn't save the message before sending, so it was not sent. Try again.");
    reopenDraft(draftId);
    return;
  }
  const existingKeys = existingKeysOf(draft);
  const input: SendMessageInput = {
    sendId,
    draft: built,
    ...(draft.remindAt !== undefined && draft.remindAt !== null
      ? { remindAt: draft.remindAt }
      : {}),
    ...(draft.conversationId === null ? {} : { conversationId: draft.conversationId }),
    ...(existingKeys.length === 0 ? {} : { existingKeys }),
  };
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.sendSubmit](input)),
  );
  if (Exit.isFailure(exit)) {
    const error = failureOf(exit);
    if (isDraftInvalid(error) || isControllerUnavailable(error)) {
      if (isControllerUnavailable(error)) appAtomRegistry.set(controllerProblemAtom, error.reason);
      finishFailed(draftId, error.message);
      return;
    }
    void followSend(draftId, sendId);
    return;
  }
  applySendStatus(draftId, exit.value);
  if (!isSettled(draftId)) void followSend(draftId, sendId);
}

function composerStateOf(draft: ComposeDraft): ScheduledComposerState {
  const quoted =
    draft.quoted === null
      ? null
      : {
          ...(draft.quoted.author === undefined ? {} : { author: draft.quoted.author }),
          ...(draft.quoted.partial === undefined ? {} : { partial: draft.quoted.partial }),
          header: draft.quoted.header,
          html: draft.quoted.html,
          text: draft.quoted.text,
        };
  return { html: draft.html, text: draft.text, quoted };
}

/** Reopens a cancelled scheduled send as a local draft, optionally opening the composer. */
export function reopenFromScheduled(item: ScheduledSend, open = true): string {
  const { draft: stored, composer } = item;
  let html: string;
  if (composer !== undefined) html = composer.html;
  else if (stored.html !== null) html = stored.html;
  else html = stored.text === "" ? "" : textToHtml(stored.text);
  const text = composer !== undefined ? composer.text : stored.text;
  const quoted: QuotedOriginal | null = composer !== undefined ? composer.quoted : null;
  const status: DraftStatus =
    item.failure === undefined ? { _tag: "editing" } : { _tag: "failed", message: item.failure };
  const draft: ComposeDraft = {
    ...blankDraft(),
    kind: stored.replyContext?.kind ?? "new",
    conversationId: item.conversationId,
    conversationRow: null,
    accountId: stored.accountId,
    fromAddress: stored.fromAddress,
    fromChosen: true,
    to: stored.to,
    cc: stored.cc,
    bcc: stored.bcc,
    showCcBcc: stored.cc.length + stored.bcc.length > 0,
    subject: stored.subject,
    initialHtml: html,
    html,
    text,
    attachments: stored.attachments.map((attachment) => ({
      id: randomId(),
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.data.byteLength,
      data: attachment.data,
    })),
    replyContext: stored.replyContext,
    quoted,
    status,
    remindAt: item.remindAt ?? null,
  };
  stageDraft(draft, open);
  return draft.id;
}

/** Cancels a scheduled send on the server and reopens it in the composer for editing. */
export async function cancelScheduledAndReopen(id: SendId): Promise<string | null> {
  const removed = await cancelScheduledSend(id);
  if (removed === null) return null;
  return reopenFromScheduled(removed, true);
}

/** Cancels a scheduled send and sends it immediately through the normal outbox and status path. */
export async function sendScheduledNow(item: ScheduledSend): Promise<void> {
  const removed = await cancelScheduledSend(item.id);
  if (removed === null) return;
  const draftId = reopenFromScheduled(removed, false);
  await sendDraft(draftId);
}

/** Schedules a draft on the server to be handed to Mail at `sendAt`. */
export async function scheduleDraftSend(draftId: string, sendAt: Date): Promise<boolean> {
  const draft = readDraft(draftId);
  if (draft === undefined || draftProblem(draft) !== null) return false;
  if (draft.status._tag !== "editing" && draft.status._tag !== "failed") return false;
  const built = buildDraft(draft);
  if (built === null) return false;
  const sendAtIso = DateTime.formatIso(DateTime.makeUnsafe(sendAt.getTime()));
  const id = SendId.make(randomId());
  const existingKeys = existingKeysOf(draft);
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.sendSchedule]({
        id,
        sendAt: sendAtIso,
        draft: built,
        composer: composerStateOf(draft),
        conversationId: draft.conversationId,
        ...(existingKeys.length === 0 ? {} : { existingKeys }),
        ...(draft.remindAt !== undefined && draft.remindAt !== null
          ? { remindAt: draft.remindAt }
          : {}),
      }),
    ),
  );
  if (Exit.isFailure(exit)) {
    const error = failureOf(exit);
    const message =
      isDraftInvalid(error) || isScheduledRefused(error)
        ? error.message
        : "Maildust could not schedule this message.";
    failDraft(draftId, message);
    return false;
  }
  const scheduled = exit.value;
  rememberSender(draft);
  addScheduledOptimistic(scheduled);
  removeDraft(draftId);
  const label = `Scheduled for ${longWakeTime(sendAt)}`;
  let undone = false;
  const undo = () => {
    if (undone) return;
    undone = true;
    clearUndo(undo);
    dismissToast(`schedule-${scheduled.id}`);
    void cancelScheduledAndReopen(scheduled.id);
  };
  setUndo({ label, run: undo });
  showToast({
    id: `schedule-${scheduled.id}`,
    title: label,
    action: { label: "Undo", run: undo },
  });
  return true;
}

/** Whether sending this draft settles the conversation it answers: a reply or reply all does. */
export function settlesOnSend(draft: ComposeDraft): boolean {
  if (draft.conversationRow === null) return false;
  return draft.kind === "reply" || draft.kind === "replyAll";
}

/**
 * Replying settles: once Mail has taken the reply, the conversation it answered is settled too,
 * as far as its messages are in an inbox then and were there when the reply began. Anything of
 * the conversation that reached an inbox since still needs the owner, so then nothing settles.
 * It happens once, however often the send reports in, and never for a send that failed.
 */
async function settleAfterSend(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined || draft.settleOnSend !== true || draft.conversationRow === null) return;
  updateDraft(draftId, { settleOnSend: false });
  if (draft.inboxAtReply === undefined) return;
  const seen = new Set(draft.inboxAtReply);
  const inInbox = await readConversationInbox(draft.conversationRow.conversationId);
  if (inInbox === null || inInbox.length === 0) return;
  if (inInbox.some((message) => !seen.has(message.key))) return;
  stepPastRows(conversationsEmptiedBy(new Set(inInbox.map((message) => message.id))), "app");
  void actOnMessages({ _tag: "archive" }, inInbox, {
    label: "Settled",
    scopeKey: placeScopeKey("inbox", null),
    onlyFromInbox: true,
    rows: [draft.conversationRow],
  });
}

/** Copies a draft that may have gone out into a new one, after the user checked Sent. */
export function editAsNewDraft(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined) return;
  const copy: ComposeDraft = {
    ...draft,
    id: randomId(),
    initialHtml: draft.html === "" ? draft.initialHtml : draft.html,
    status: { _tag: "editing" },
    createdAt: Date.now(),
  };
  removeDraft(draftId);
  openDraft(copy);
}

type PersistResult = "saved" | "failed" | "unavailable";

let persistDrafts: () => Promise<PersistResult> = () => Promise.resolve("unavailable");

/**
 * Lets draft storage write a send's id before the send leaves, so a crash in between can never
 * bring the draft back as sendable. A failed write stops the send.
 */
export function setDraftPersister(persist: () => Promise<PersistResult>) {
  persistDrafts = persist;
}

/**
 * Picks up sends that were on their way when the window last closed, from the stored drafts. A
 * message still in its undo window never reached Mail, so it gets a fresh window and goes out
 * once, with the send id it was saved with.
 */
export function resumeSends(stored: ReadonlyArray<ComposeDraft>) {
  for (const draft of stored) {
    const status = draft.status;
    if (status._tag === "scheduled") {
      holdForUndo(draft.id, status.sendId, UNDO_SEND_MILLIS);
      continue;
    }
    if (status._tag === "submitting" || status._tag === "sending" || status._tag === "sent") {
      void followSend(draft.id, status.sendId);
    }
  }
}

export function draftTitle(draft: ComposeDraft): string {
  if (draft.subject.trim() !== "") return draft.subject;
  const firstRecipient = draft.to[0];
  if (firstRecipient !== undefined) return `To ${displayName(firstRecipient)}`;
  return "New message";
}
