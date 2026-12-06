import type {
  Account,
  AccountId,
  Address,
  MessageDetail,
  ReplyContext,
  ReplyKind,
} from "@maildust/contracts";

import { prefixedSubject } from "./subjectPrefix.ts";

const ADDRESS_PATTERN = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const UNKNOWN_SENDER = "Unknown sender";
const LONG_DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

export function quoteText(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
}

export function formatLongDate(isoDate: string): string {
  return LONG_DATE_TIME_FORMAT.format(Date.parse(isoDate));
}

export function isValidAddress(address: string): boolean {
  return ADDRESS_PATTERN.test(address);
}

export function sameAddress(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** Whether this is a real address. The store reports a sender it has no address for as a stand-in. */
export function hasAddress(address: Address): boolean {
  return address.address.includes("@");
}

/** A comma or semicolon in a name would read as the end of the address, so such a name is quoted. */
const ADDRESS_SEPARATOR = /[,;]/;

/**
 * An address as written, `Name <address>`, with the name decoded but not cleaned for display: it
 * goes into what is sent, such as a forward's From line or a reply's attribution. A name holding
 * a comma or semicolon, such as `Smith, John`, is quoted so the address reads back as one.
 */
export function formatAddress(address: Address): string {
  const name = address.name?.trim() ?? "";
  if (!hasAddress(address)) return name === "" ? UNKNOWN_SENDER : name;
  if (name === "") return address.address;
  if (ADDRESS_SEPARATOR.test(name)) return `"${address.name}" <${address.address}>`;
  return `${address.name} <${address.address}>`;
}

export function formatAddressList(addresses: ReadonlyArray<Address>): string {
  return addresses.map(formatAddress).join(", ");
}

/** Who a draft is from: an account and one of its addresses. */
export interface SenderChoice {
  readonly accountId: AccountId;
  readonly fromAddress: string;
}

/**
 * The sender of a reply or forward: the account that received the message, from the address it
 * was sent to when that is one of the account's own, else the account's default.
 */
export function replySender(
  detail: MessageDetail,
  accounts: ReadonlyArray<Account>,
): SenderChoice | null {
  const account =
    accounts.find((candidate) => candidate.id === detail.summary.accountId) ??
    accounts.find((candidate) => candidate.identities.length > 0);
  if (account === undefined) return null;
  const recipients = [...detail.to, ...detail.cc, ...detail.bcc];
  const addressedTo = account.identities.find((identity) =>
    recipients.some((recipient) => sameAddress(recipient.address, identity.address)),
  );
  const fromAddress = addressedTo?.address ?? account.identities[0]?.address;
  if (fromAddress === undefined) return null;
  return { accountId: account.id, fromAddress };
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

/**
 * Who a reply goes to: the sender or their reply-to address, everyone else on the message too for
 * reply all, never the owner's own addresses. A message the owner sent is answered to its
 * recipients. A forward starts with nobody.
 */
export function replyRecipients(
  kind: ReplyKind,
  detail: MessageDetail,
  ownAddresses: ReadonlyArray<string>,
): { readonly to: ReadonlyArray<Address>; readonly cc: ReadonlyArray<Address> } {
  const { summary } = detail;
  const replyTargets = (detail.replyTo.length > 0 ? detail.replyTo : [summary.from]).filter(
    (address) => isValidAddress(address.address),
  );
  let to: ReadonlyArray<Address> = [];
  let cc: ReadonlyArray<Address> = [];
  const sentByMe = ownAddresses.some((address) => sameAddress(address, summary.from.address));
  if (kind === "reply") to = sentByMe ? withoutAddresses(detail.to, ownAddresses) : replyTargets;
  if (kind === "replyAll") {
    to = sentByMe
      ? withoutAddresses(detail.to, ownAddresses)
      : withoutAddresses([...replyTargets, ...detail.to], ownAddresses);
    cc = withoutAddresses(detail.cc, [...ownAddresses, ...to.map((address) => address.address)]);
    if (to.length === 0 && cc.length > 0) {
      to = cc;
      cc = [];
    }
  }
  if (to.length === 0 && kind !== "forward") to = sentByMe ? detail.to : replyTargets;
  return { to, cc };
}

/** The subject of a reply or forward of this message. */
export function replySubject(kind: ReplyKind, detail: MessageDetail): string {
  return prefixedSubject(detail.summary.subject, kind === "forward" ? "forward" : "reply");
}

/** Threads a reply or forward onto the message with its Message-ID and references. */
export function replyContextFor(kind: ReplyKind, detail: MessageDetail): ReplyContext {
  const { summary } = detail;
  const messageId = detail.replyHeaders.messageId;
  const references = [...detail.replyHeaders.references];
  if (messageId !== null && !references.includes(messageId)) references.push(messageId);
  return {
    kind,
    original: { id: summary.id, key: summary.key, mailboxId: summary.mailboxId },
    inReplyTo: messageId,
    references,
  };
}

export interface Quote {
  readonly partial: boolean;
  readonly header: string;
  readonly html: string;
  readonly text: string;
}

/**
 * The original under a reply, as "On …, … wrote:" over a quote, or under a forward, as the
 * forwarded header over the message. `body` is the original as HTML and text; `selection`, when
 * given, is quoted instead of all of it.
 */
export function quoteFor(
  kind: ReplyKind,
  detail: MessageDetail,
  body: { readonly html: string; readonly text: string },
  selection: string | null,
): Quote {
  const { summary } = detail;
  const partial = kind !== "forward" && selection !== null;
  const quoted = partial ? { html: textToHtml(selection), text: selection } : body;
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
      partial: false,
      header: "Forwarded message",
      html: `<div>${lines.map(escapeHtml).join("<br>")}</div><br>${quoted.html}`,
      text: `${lines.join("\n")}\n\n${quoted.text}`,
    };
  }
  const header = `On ${sentAt}, ${formatAddress(summary.from)} wrote:`;
  return {
    partial,
    header,
    html: `<div class="moz-cite-prefix">${escapeHtml(header)}</div><blockquote type="cite" style="margin:0 0 0 0.8ex;border-left:1px solid #ccc;padding-left:1ex">${quoted.html}</blockquote>`,
    text: `${header}\n${quoteText(quoted.text)}`,
  };
}

/** What is sent: the writer's own words, then the signature, then the quote. */
export function sentBodies(
  own: { readonly html: string; readonly text: string },
  signature: { readonly html: string; readonly text: string } | null,
  quote: { readonly html: string; readonly text: string } | null,
): { readonly html: string; readonly text: string } {
  const quotedHtml = quote === null ? "" : `<br>${quote.html}`;
  const quotedText = quote === null ? "" : `\n\n${quote.text}`;
  const signatureHtml = signature === null ? "" : `<div>${signature.html}</div>`;
  const signatureText = signature === null ? "" : `\n\n${signature.text}`;
  return {
    html: `${own.html}${signatureHtml}${quotedHtml}`,
    text: `${own.text}${signatureText}${quotedText}`,
  };
}
