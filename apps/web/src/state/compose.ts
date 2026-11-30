import {
  DraftInvalidError,
  MAIL_METHODS,
  MAX_DRAFT_ATTACHMENT_BYTES,
  MailControllerUnavailableError,
  SendId,
  SendNotFoundError,
  type Account,
  type AccountId,
  type Address,
  type Draft,
  type MessageDetail,
  type ReplyKind,
  type SendFailureReason,
  type SendState,
  type SendStatus,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import {
  displayName,
  formatAddress,
  formatAddressList,
  isValidAddress,
  sameAddress,
} from "../lib/addresses";
import { escapeHtml, htmlToText, quoteText, textToHtml } from "../lib/html";
import { parseMailtoLink } from "../lib/links";
import { showToast } from "../lib/toasts";
import { formatLongDate, randomId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { controllerProblemAtom } from "./actions";
import { failureOf } from "./loadable";
import { accounts } from "./mailData";
import { fetchAttachment } from "./reader";
import { refOf } from "./scopes";

export interface ComposeAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly data: Uint8Array;
}

export interface QuotedOriginal {
  readonly header: string;
  readonly html: string;
  readonly text: string;
}

/**
 * Where a draft is. `sent` means Mail accepted it and only the confirmation from its Sent mailbox
 * is outstanding. `failed` means it definitely did not go out, so a retry is safe. `uncertain`
 * means it may have gone out, so it is never sent again from here.
 */
export type DraftStatus =
  | { readonly _tag: "editing" }
  | { readonly _tag: "submitting"; readonly sendId: SendId }
  | { readonly _tag: "sending"; readonly sendId: SendId; readonly state: SendState }
  | { readonly _tag: "sent"; readonly sendId: SendId }
  | { readonly _tag: "failed"; readonly message: string }
  | { readonly _tag: "uncertain"; readonly message: string };

export interface ComposeDraft {
  readonly id: string;
  readonly kind: "new" | ReplyKind;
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
}

export const draftsAtom = Atom.make<ReadonlyArray<ComposeDraft>>([]).pipe(Atom.keepAlive);
export const openDraftIdAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

const isDraftInvalid = Schema.is(DraftInvalidError);
const isControllerUnavailable = Schema.is(MailControllerUnavailableError);
const isSendNotFound = Schema.is(SendNotFoundError);

const FOLLOW_ATTEMPTS = 5;
const FOLLOW_RETRY_MILLIS = 1_000;

const SEND_FAILURE_MESSAGES: Record<SendFailureReason, string> = {
  mailNotRunning: "Apple Mail is not running. Open Mail and try again.",
  automationDenied:
    "Mailbridge is not allowed to control Apple Mail. Allow it in System Settings, Privacy & Security, Automation.",
  importFailed: "Mail could not take the message.",
  rejectedByMail: "Mail refused to send the message.",
  timedOut: "Mail did not respond in time.",
  readOnly: "Mailbridge is running read-only, so it does not send.",
  lostTrack: "Mailbridge lost track of this message while sending.",
};

const MAY_HAVE_SENT_MESSAGE =
  "This message may already have gone out. Check Sent in Mail before writing it again.";

function readDraft(id: string): ComposeDraft | undefined {
  return appAtomRegistry.get(draftsAtom).find((draft) => draft.id === id);
}

export function updateDraft(id: string, patch: Partial<ComposeDraft>) {
  appAtomRegistry.update(draftsAtom, (current) =>
    current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)),
  );
}

function updateDraftWith(id: string, change: (draft: ComposeDraft) => Partial<ComposeDraft>) {
  appAtomRegistry.update(draftsAtom, (current) =>
    current.map((draft) => (draft.id === id ? { ...draft, ...change(draft) } : draft)),
  );
}

function removeDraft(id: string) {
  appAtomRegistry.update(draftsAtom, (current) => current.filter((draft) => draft.id !== id));
  if (appAtomRegistry.get(openDraftIdAtom) === id) appAtomRegistry.set(openDraftIdAtom, null);
}

function defaultAccount(): Account | null {
  return appAtomRegistry.get(accounts.atom).value?.[0] ?? null;
}

function blankDraft(): ComposeDraft {
  const account = defaultAccount();
  return {
    id: randomId(),
    kind: "new",
    accountId: account?.id ?? null,
    fromAddress: account?.addresses[0] ?? null,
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

function openDraft(draft: ComposeDraft) {
  appAtomRegistry.update(draftsAtom, (current) => [...current, draft]);
  appAtomRegistry.set(openDraftIdAtom, draft.id);
}

/** Starts a message from a `mailto:` link, such as one clicked in an email. */
export function startMessageFromLink(href: string) {
  const prefill = parseMailtoLink(href);
  if (prefill === null) return;
  openDraft({
    ...blankDraft(),
    to: prefill.to,
    cc: prefill.cc,
    bcc: prefill.bcc,
    showCcBcc: prefill.cc.length + prefill.bcc.length > 0,
    subject: prefill.subject,
    initialHtml: prefill.body === "" ? "" : textToHtml(prefill.body),
    html: prefill.body === "" ? "" : textToHtml(prefill.body),
    text: prefill.body,
  });
}

export function startNewMessage() {
  const unsent = appAtomRegistry
    .get(draftsAtom)
    .find((draft) => draft.kind === "new" && draft.status._tag === "editing" && isEmpty(draft));
  if (unsent !== undefined) {
    appAtomRegistry.set(openDraftIdAtom, unsent.id);
    return;
  }
  openDraft(blankDraft());
}

export function reopenDraft(id: string) {
  const draft = readDraft(id);
  if (draft === undefined) return;
  appAtomRegistry.set(openDraftIdAtom, id);
}

export function closeCompose() {
  const id = appAtomRegistry.get(openDraftIdAtom);
  appAtomRegistry.set(openDraftIdAtom, null);
  if (id === null) return;
  const draft = readDraft(id);
  if (draft !== undefined && draft.status._tag === "editing" && isEmpty(draft)) removeDraft(id);
}

export function discardDraft(id: string) {
  removeDraft(id);
}

function isEmpty(draft: ComposeDraft): boolean {
  return (
    draft.kind === "new" &&
    draft.to.length === 0 &&
    draft.cc.length === 0 &&
    draft.bcc.length === 0 &&
    draft.subject.trim() === "" &&
    draft.text.trim() === "" &&
    draft.attachments.length === 0
  );
}

function prefixedSubject(subject: string, prefix: "Re:" | "Fwd:"): string {
  const pattern = prefix === "Re:" ? /^re:/i : /^(fwd?|fw):/i;
  if (pattern.test(subject.trim())) return subject;
  return `${prefix} ${subject}`;
}

function ownAddresses(): ReadonlyArray<string> {
  return (appAtomRegistry.get(accounts.atom).value ?? []).flatMap((account) => account.addresses);
}

function withoutAddresses(
  addresses: ReadonlyArray<Address>,
  excluded: ReadonlyArray<string>,
): ReadonlyArray<Address> {
  const seen = new Set<string>();
  const kept: Array<Address> = [];
  for (const address of addresses) {
    const id = address.address.toLowerCase();
    if (seen.has(id) || excluded.some((own) => sameAddress(own, address.address))) continue;
    seen.add(id);
    kept.push(address);
  }
  return kept;
}

function originalBody(detail: MessageDetail): { readonly html: string; readonly text: string } {
  const text = detail.body.text ?? (detail.body.html === null ? "" : htmlToText(detail.body.html));
  const html = detail.body.html ?? textToHtml(text);
  return { html, text };
}

function quoteFor(kind: ReplyKind, detail: MessageDetail): QuotedOriginal {
  const { summary } = detail;
  const body = originalBody(detail);
  const sentAt = formatLongDate(detail.sentAt ?? summary.receivedAt);
  if (kind === "forward") {
    const lines = [
      "---------- Forwarded message ----------",
      `From: ${formatAddress(summary.from)}`,
      `Date: ${sentAt}`,
      `Subject: ${summary.subject}`,
      `To: ${formatAddressList(detail.to)}`,
      ...(detail.cc.length > 0 ? [`Cc: ${formatAddressList(detail.cc)}`] : []),
    ];
    return {
      header: "Forwarded message",
      html: `<div>${lines.map(escapeHtml).join("<br>")}</div><br>${body.html}`,
      text: `${lines.join("\n")}\n\n${body.text}`,
    };
  }
  const header = `On ${sentAt}, ${formatAddress(summary.from)} wrote:`;
  return {
    header,
    html: `<div>${escapeHtml(header)}</div><blockquote type="cite" style="margin:0 0 0 0.8ex;border-left:1px solid #ccc;padding-left:1ex">${body.html}</blockquote>`,
    text: `${header}\n${quoteText(body.text)}`,
  };
}

function sendingAccountFor(
  detail: MessageDetail,
): { accountId: AccountId; fromAddress: string } | null {
  const all = appAtomRegistry.get(accounts.atom).value ?? [];
  const account = all.find((candidate) => candidate.id === detail.summary.accountId) ?? all[0];
  if (account === undefined) return null;
  const recipients = [...detail.to, ...detail.cc, ...detail.bcc];
  const addressedTo = account.addresses.find((own) =>
    recipients.some((recipient) => sameAddress(recipient.address, own)),
  );
  return { accountId: account.id, fromAddress: addressedTo ?? account.addresses[0] ?? "" };
}

/** Starts a reply, reply all or forward of a message, threaded with its headers. */
export function startReply(kind: ReplyKind, detail: MessageDetail) {
  const { summary } = detail;
  const sender = sendingAccountFor(detail);
  const own = ownAddresses();
  const replyTargets = (detail.replyTo.length > 0 ? detail.replyTo : [summary.from]).filter(
    (address) => isValidAddress(address.address),
  );
  let to: ReadonlyArray<Address> = [];
  let cc: ReadonlyArray<Address> = [];
  if (kind === "reply") to = replyTargets;
  if (kind === "replyAll") {
    const sentByMe = own.some((address) => sameAddress(address, summary.from.address));
    to = sentByMe
      ? withoutAddresses(detail.to, own)
      : withoutAddresses([...replyTargets, ...detail.to], own);
    cc = withoutAddresses(detail.cc, [...own, ...to.map((address) => address.address)]);
    if (to.length === 0) to = replyTargets;
  }
  const messageId = detail.replyHeaders.messageId;
  const references = [...detail.replyHeaders.references];
  if (messageId !== null && !references.includes(messageId)) references.push(messageId);
  const draft: ComposeDraft = {
    ...blankDraft(),
    kind,
    accountId: sender?.accountId ?? null,
    fromAddress: sender?.fromAddress ?? null,
    to,
    cc,
    showCcBcc: cc.length > 0,
    subject: prefixedSubject(summary.subject, kind === "forward" ? "Fwd:" : "Re:"),
    replyContext: {
      kind,
      original: refOf(summary),
      inReplyTo: messageId,
      references,
    },
    quoted: quoteFor(kind, detail),
  };
  openDraft(draft);
  if (kind === "forward") void attachOriginalFiles(draft.id, detail);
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
  const quotedHtml = draft.quoted === null ? "" : `<br>${draft.quoted.html}`;
  const quotedText = draft.quoted === null ? "" : `\n\n${draft.quoted.text}`;
  return {
    accountId: draft.accountId,
    fromAddress: draft.fromAddress,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    html: `${draft.html}${quotedHtml}`,
    text: `${draft.text}${quotedText}`,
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
  showToast({ title: "Message sent", description: draft.subject });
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
      finishAccepted(draftId, status.sendId);
      return;
    case "delivered":
      finishDelivered(draftId);
      return;
    case "unconfirmed":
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
  return tag === "editing" || tag === "failed" || tag === "uncertain";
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

/**
 * Hands the draft to the server and closes the compose window at once; progress follows in the
 * outbox. A draft that fails comes back with the reason, nothing lost. A draft that may have gone
 * out is never sent again from here.
 */
export async function sendDraft(draftId: string) {
  const draft = readDraft(draftId);
  if (draft === undefined || draftProblem(draft) !== null) return;
  if (draft.status._tag !== "editing" && draft.status._tag !== "failed") return;
  const built = buildDraft(draft);
  if (built === null) return;
  const sendId = SendId.make(randomId());
  updateDraft(draftId, { status: { _tag: "submitting", sendId } });
  if (appAtomRegistry.get(openDraftIdAtom) === draftId) appAtomRegistry.set(openDraftIdAtom, null);
  if ((await persistDrafts()) === "failed") {
    failDraft(draftId, "Couldn't save the draft before sending, so it was not sent. Try again.");
    appAtomRegistry.set(openDraftIdAtom, draftId);
    return;
  }
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.sendSubmit]({ sendId, draft: built }),
    ),
  );
  if (Exit.isFailure(exit)) {
    const error = failureOf(exit);
    if (isDraftInvalid(error) || isControllerUnavailable(error)) {
      if (isControllerUnavailable(error)) appAtomRegistry.set(controllerProblemAtom, error.reason);
      failDraft(draftId, error.message);
      appAtomRegistry.set(openDraftIdAtom, draftId);
      return;
    }
    void followSend(draftId, sendId);
    return;
  }
  applySendStatus(draftId, exit.value);
  if (!isSettled(draftId)) void followSend(draftId, sendId);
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

/** Picks up sends that were on their way when the window last closed, from the stored drafts. */
export function resumeSends(stored: ReadonlyArray<ComposeDraft>) {
  for (const draft of stored) {
    const status = draft.status;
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
