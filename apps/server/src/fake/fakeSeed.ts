import {
  AccountId,
  AttachmentId,
  ConversationId,
  MailboxId,
  MessageId,
  MessageKey,
  type Account,
  type Address,
  type AttachmentMeta,
  type Mailbox,
  type MailboxRole,
  type MessageRef,
  type MessageSummary,
  type ReplyHeaders,
  type UnsubscribeOffer,
} from "@maildust/contracts";
import { decodeEncodedWords, headerDisplayText } from "@maildust/shared/encodedWords";
import { snippetText } from "@maildust/shared/snippet";
import * as DateTime from "effect/DateTime";

import { listSenderName } from "../senderName/senderDisplayName.ts";
import { ATTACHMENT_CONVERSATIONS } from "./fakeAttachmentMail.ts";
import { pdfFile } from "./fakeFiles.ts";
import type { BehaviourRole } from "../store/appleAccounts.ts";
import { assignRoles } from "../store/mailboxCatalog.ts";
import type { RoleHints } from "../store/mailboxRoleHints.ts";
import { htmlToPlainText } from "../store/messageHtml.ts";
import { readableName } from "../store/messageRows.ts";

export interface FakeAttachment {
  readonly meta: AttachmentMeta;
  readonly data: Uint8Array;
}

export interface FakeMessage {
  readonly summary: MessageSummary;
  /** False for a message Mail has indexed but whose body it has not downloaded yet. */
  readonly bodyDownloaded: boolean;
  readonly sentAt: string;
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly replyTo: ReadonlyArray<Address>;
  readonly replyHeaders: ReplyHeaders;
  readonly html: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<FakeAttachment>;
  /** What the message offers for unsubscribing, for the senders that are newsletters. */
  readonly unsubscribe?: UnsubscribeOffer;
}

export type FakeMailbox = Omit<Mailbox, "unreadCount" | "totalCount">;

/** What the real store reports for a sender with no address, so the fake has the same shape. */
export const UNKNOWN_SENDER_ADDRESS = "unknown";

export interface FakeMailState {
  readonly accounts: ReadonlyArray<Account>;
  readonly mailboxes: ReadonlyArray<FakeMailbox>;
  readonly messages: ReadonlyMap<MessageId, FakeMessage>;
  readonly nextRowId: number;
  readonly randomState: number;
}

interface MailboxSeed {
  readonly path: ReadonlyArray<string>;
  readonly role: MailboxRole;
}

interface AccountSeed {
  readonly account: Account;
  readonly mailboxes: ReadonlyArray<MailboxSeed>;
  /** How much of the usual volume of mail the account gets. */
  readonly share?: number;
}

function smallAccount(id: string, name: string, address: string): AccountSeed {
  return {
    account: {
      id: AccountId.make(id),
      name,
      kind: "imap",
      identities: [{ name: "Alex Rivera", address }],
    },
    mailboxes: [
      { path: ["INBOX"], role: "inbox" },
      { path: ["Archive"], role: "archive" },
      { path: ["Sent"], role: "sent" },
      { path: ["Drafts"], role: "drafts" },
      { path: ["Trash"], role: "trash" },
      { path: ["Junk"], role: "junk" },
    ],
    share: 0.05,
  };
}

/**
 * A small account whose mailbox roles are worked out the way the real store works them out, from
 * the names and from the account's Mailbox Behaviours, so the fake shows what each rule does.
 */
function accountFromMail(
  id: string,
  name: string,
  address: string,
  paths: ReadonlyArray<ReadonlyArray<string>>,
  behaviours: ReadonlyArray<readonly [BehaviourRole, string]> = [],
): AccountSeed {
  const hints: RoleHints = { behaviours: new Map(behaviours), specialUse: new Map() };
  const roles = assignRoles(
    paths.map((path) => ({ accountId: id, path })),
    { isGmail: () => false, hints: () => hints },
  );
  return {
    account: {
      id: AccountId.make(id),
      name,
      kind: "imap",
      identities: [{ name: "Alex Rivera", address }],
    },
    mailboxes: paths.map((path, index) => ({ path, role: roles[index] ?? "other" })),
    share: 0.05,
  };
}

const ACCOUNT_SEEDS: ReadonlyArray<AccountSeed> = [
  {
    account: {
      id: AccountId.make("acct-personal"),
      name: "Personal",
      kind: "gmail",
      identities: [
        { name: "Alex Rivera", address: "alex.rivera@example.com" },
        { name: "Alex Rivera", address: "alex@rivera.example" },
      ],
    },
    mailboxes: [
      { path: ["INBOX"], role: "inbox" },
      { path: ["[Gmail]", "All Mail"], role: "archive" },
      { path: ["[Gmail]", "Sent Mail"], role: "sent" },
      { path: ["[Gmail]", "Drafts"], role: "drafts" },
      { path: ["[Gmail]", "Trash"], role: "trash" },
      { path: ["[Gmail]", "Spam"], role: "junk" },
      { path: ["Receipts"], role: "other" },
      { path: ["Travel"], role: "other" },
    ],
  },
  {
    account: {
      id: AccountId.make("acct-work"),
      name: "Work",
      kind: "exchange",
      identities: [{ name: "Alex Rivera", address: "a.rivera@example.net" }],
    },
    mailboxes: [
      { path: ["Inbox"], role: "inbox" },
      { path: ["Archive"], role: "archive" },
      { path: ["Sent Items"], role: "sent" },
      { path: ["Drafts"], role: "drafts" },
      { path: ["Deleted Items"], role: "trash" },
      { path: ["Junk Email"], role: "junk" },
      { path: ["Projects", "Atlas"], role: "other" },
      { path: ["Projects", "Beacon"], role: "other" },
    ],
  },
  {
    account: {
      id: AccountId.make("acct-icloud"),
      name: "iCloud",
      kind: "icloud",
      identities: [{ name: null, address: "alex@example.org" }],
    },
    mailboxes: [
      { path: ["INBOX"], role: "inbox" },
      { path: ["Archive"], role: "archive" },
      { path: ["Sent Messages"], role: "sent" },
      { path: ["Drafts"], role: "drafts" },
      { path: ["Deleted Messages"], role: "trash" },
      { path: ["Junk"], role: "junk" },
    ],
  },
  smallAccount("acct-studio", "Studio", "alex@studio.example"),
  accountFromMail("acct-family", "Family", "alex@family.example", [
    ["INBOX"],
    ["Archiv"],
    ["Gesendet"],
    ["Entwürfe"],
    ["Papierkorb"],
    ["Spam"],
  ]),
  accountFromMail("acct-club", "Climbing club", "alex@club.example", [
    ["INBOX"],
    ["Sent Messages"],
    ["Drafts"],
    ["Deleted Messages"],
    ["Junk"],
  ]),
  accountFromMail(
    "acct-side",
    "Side project",
    "alex@side.example",
    [["INBOX"], ["Kept"], ["kept"], ["Sent"], ["Drafts"], ["Trash"], ["Junk"]],
    [["archive", "Kept"]],
  ),
  {
    account: {
      id: AccountId.make("on-my-mac"),
      name: "On My Mac",
      kind: "local",
      identities: [],
    },
    mailboxes: [{ path: ["Deleted Messages"], role: "trash" }],
    share: 0,
  },
];

const SENDERS: ReadonlyArray<Address> = [
  { name: "Priya Natarajan", address: "priya@example.net" },
  { name: "Marcus Lindqvist", address: "marcus.l@example.net" },
  { name: "Atlas Build Bot", address: "builds@atlas.example.net" },
  { name: "Hannah Okafor", address: "hannah.okafor@example.com" },
  { name: "Northwind Air", address: "itinerary@northwind.example" },
  { name: "Juniper Books", address: "orders@juniper.example" },
  { name: "Tomás Ferreira", address: "tomas@example.org" },
  { name: "Grace Liu", address: "grace.liu@example.com" },
  { name: "Calendar", address: "calendar@example.net" },
  { name: "Riverside Climbing", address: "hello@riverside.example" },
  { name: "Sam Whitaker", address: "sam.w@example.org" },
  { name: null, address: "noreply@utilities.example" },
  { name: "Mail Delivery System", address: UNKNOWN_SENDER_ADDRESS },
];

const TOPICS: ReadonlyArray<{ readonly subject: string; readonly body: string }> = [
  {
    subject: "Atlas launch checklist",
    body: "Here is the latest checklist for the Atlas launch. Two items are still open: the migration dry run and the support handover. Can you take a look before Thursday?",
  },
  {
    subject: "Your flight to Lisbon is confirmed",
    body: "Thanks for booking with Northwind Air. Your seat is 14C and boarding starts 40 minutes before departure. You can check in online 24 hours ahead.",
  },
  {
    subject: "Order 48213 has shipped",
    body: "Good news: your order is on its way. Three books are in this parcel and the last one ships separately next week.",
  },
  {
    subject: "Quarterly planning notes",
    body: "Attached are the notes from today's planning session. The main open question is whether Beacon moves into Q3 or stays a side project.",
  },
  {
    subject: "Dinner on Saturday?",
    body: "We are thinking of trying the new place on Harbour Street around seven. Let me know if that works for you two.",
  },
  {
    subject: "Build failed on main",
    body: "The nightly build failed in the integration stage. The first failing step was the schema check. Logs are attached to the run.",
  },
  {
    subject: "Invoice for November",
    body: "Your invoice for November is ready. The amount will be charged to the card on file on the first of next month.",
  },
  {
    subject: "Design review moved to 3pm",
    body: "Heads up, the design review is now at 3pm in the large room. Same agenda, we just needed more time for the prototype.",
  },
  {
    subject: "Photos from the trip",
    body: "Finally sorted through everything from the coast. I picked the best twenty or so, the rest are in the shared album.",
  },
  {
    subject: "Membership renewal",
    body: "Your climbing membership renews at the end of the month. Reply to this message if you would like to pause it over the holidays.",
  },
  {
    subject: "Beacon prototype feedback",
    body: "I tried the prototype this morning. The onboarding is clear, but the sync screen is confusing when the network drops.",
  },
  {
    subject: "Weekly digest",
    body: "Here is what happened this week: four new comments on your posts, two event invitations and one reminder you set.",
  },
];

const ATTACHMENT_KINDS: ReadonlyArray<{ readonly extension: string; readonly mimeType: string }> = [
  { extension: "pdf", mimeType: "application/pdf" },
  { extension: "png", mimeType: "image/png" },
  {
    extension: "xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
];

const MESSAGES_PER_ROLE: Partial<Record<MailboxRole, number>> = {
  inbox: 160,
  archive: 60,
  sent: 25,
  trash: 8,
  junk: 5,
  other: 15,
};

/** A small deterministic generator so the made-up mailbox is the same on every launch. */
function nextRandom(state: number): readonly [number, number] {
  const next = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(next ^ (next >>> 15), 1 | next);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  const value = ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  return [value, next];
}

class Random {
  state: number;

  constructor(seed: number) {
    this.state = seed;
  }

  next(): number {
    const [value, state] = nextRandom(this.state);
    this.state = state;
    return value;
  }

  pick<A>(values: ReadonlyArray<A>): A {
    return values[Math.floor(this.next() * values.length)] as A;
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }
}

export function mailboxIdFor(accountId: AccountId, path: ReadonlyArray<string>): MailboxId {
  return MailboxId.make(`${accountId}/${path.map(encodeURIComponent).join("/")}`);
}

export function isoAt(epochMillis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(epochMillis));
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function makeAttachmentBytes(fileName: string, size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  const label = new TextEncoder().encode(`Maildust fake attachment ${fileName}\n`);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = label[index % label.length] ?? 0;
  }
  return bytes;
}

interface FakeThread {
  readonly key: string;
  readonly subject: string;
  readonly lastKey: string;
}

export interface FeaturedFile {
  readonly fileName: string;
  readonly mimeType: string;
  /** How large the made-up bytes are, when neither `content` nor `bytes` gives the file. */
  readonly size?: number;
  /** The file's text, in place of made-up bytes. */
  readonly content?: string;
  /** The file itself, made only when the made-up mailbox is built. */
  readonly bytes?: () => Uint8Array;
  /** False for a file Mail has not downloaded yet, whatever the rest of the message says. */
  readonly downloaded?: boolean;
}

function featuredFileBytes(file: FeaturedFile): Uint8Array {
  if (file.bytes !== undefined) return file.bytes();
  if (file.content !== undefined) return new TextEncoder().encode(file.content);
  if (file.mimeType === "application/pdf") {
    const title = file.fileName.replace(/\.pdf$/i, "").toUpperCase();
    return pdfFile([
      { title, lines: [file.fileName, "A made-up document for the made-up mailbox."] },
    ]);
  }
  return makeAttachmentBytes(file.fileName, file.size ?? 4_096);
}

interface MessageDraft {
  readonly rowId: number;
  readonly account: Account;
  readonly mailbox: FakeMailbox;
  readonly labels: ReadonlyArray<MailboxId>;
  readonly from: Address;
  readonly to: ReadonlyArray<Address>;
  readonly subject: string;
  readonly body: string;
  readonly receivedAtMillis: number;
  readonly conversationKey: string;
  readonly inReplyTo: string | null;
  readonly isRead: boolean;
  readonly isFlagged: boolean;
  readonly attachmentCount: number;
  readonly attachmentsDownloaded: boolean;
  readonly bodyDownloaded?: boolean;
  readonly extraHtml?: string | undefined;
  /** The whole body, paragraph by paragraph, in place of the made-up greeting and sign-off. */
  readonly paragraphs?: ReadonlyArray<string>;
  /** Exactly these files, in place of made-up ones. */
  readonly files?: ReadonlyArray<FeaturedFile>;
  readonly cc?: ReadonlyArray<Address>;
  /** A body that is only this plain text, with no HTML part. */
  readonly plainText?: string;
}

/** Each fake newsletter offers a different mix, so every unsubscribe method has a message. */
const NEWSLETTER_OFFERS: Readonly<Record<string, UnsubscribeOffer>> = {
  "hello@riverside.example": {
    methods: [
      { _tag: "oneClick", url: "https://riverside.example/unsubscribe/one-click?u=fake" },
      {
        _tag: "email",
        address: "leave@riverside.example",
        subject: "unsubscribe",
        body: "unsubscribe",
      },
      {
        _tag: "page",
        url: "https://riverside.example/unsubscribe/one-click?u=fake",
        source: "header",
      },
    ],
    preferred: "oneClick",
    listKey: "list:news.riverside.example",
    unsubscribedAt: null,
  },
  "orders@juniper.example": {
    methods: [
      {
        _tag: "email",
        address: "unsubscribe@juniper.example",
        subject: "Unsubscribe",
        body: "Please remove me",
      },
    ],
    preferred: "email",
    listKey: "list:offers.juniper.example",
    unsubscribedAt: null,
  },
  "noreply@utilities.example": {
    methods: [
      { _tag: "page", url: "https://utilities.example/email-preferences?u=fake", source: "header" },
    ],
    preferred: "page",
    listKey: "sender:noreply@utilities.example",
    unsubscribedAt: null,
  },
  "itinerary@northwind.example": {
    methods: [
      { _tag: "page", url: "https://northwind.example/unsubscribe?u=fake", source: "body" },
    ],
    preferred: "page",
    listKey: "sender:itinerary@northwind.example",
    unsubscribedAt: null,
  },
};

function buildMessage(random: Random, draft: MessageDraft): FakeMessage {
  const key = MessageKey.make(`<fake-${draft.rowId}@mailbridge.example>`);
  const attachments: Array<FakeAttachment> = [];
  for (const [index, file] of (draft.files ?? []).entries()) {
    const data = featuredFileBytes(file);
    attachments.push({
      meta: {
        id: AttachmentId.make(`${draft.rowId}.${index + 1}`),
        fileName: file.fileName,
        mimeType: file.mimeType,
        size: data.length,
        isInline: false,
        contentId: null,
        isDownloaded: file.downloaded ?? draft.attachmentsDownloaded,
      },
      data,
    });
  }
  for (let index = 0; index < draft.attachmentCount; index += 1) {
    const kind = random.pick(ATTACHMENT_KINDS);
    const fileName = `${draft.subject.split(" ")[0]?.toLowerCase() ?? "file"}-${index + 1}.${kind.extension}`;
    const size = 2_048 + Math.floor(random.next() * 60_000);
    attachments.push({
      meta: {
        id: AttachmentId.make(`${draft.rowId}.${index + 1}`),
        fileName,
        mimeType: kind.mimeType,
        size,
        isInline: false,
        contentId: null,
        isDownloaded: draft.attachmentsDownloaded,
      },
      data: makeAttachmentBytes(fileName, size),
    });
  }
  const greeting = draft.to[0]?.name?.split(" ")[0] ?? "there";
  const signature = draft.from.name ?? draft.from.address;
  const paragraphs = draft.paragraphs ?? null;
  const generatedText =
    paragraphs === null
      ? `Hi ${greeting},\n\n${draft.body}\n\nThanks,\n${signature}`
      : paragraphs.join("\n\n");
  const text = draft.plainText ?? generatedText;
  const generatedHtml =
    paragraphs === null
      ? `<p>Hi ${escapeHtml(greeting)},</p><p>${escapeHtml(draft.body)}</p><p>Thanks,<br>${escapeHtml(signature)}</p>${draft.extraHtml ?? ""}`
      : `${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}${draft.extraHtml ?? ""}`;
  const html = draft.plainText === undefined ? generatedHtml : "";
  const from: Address = {
    ...draft.from,
    name: readableName(draft.from.address, draft.from.name, new Map()),
  };
  const subject = decodeEncodedWords(draft.subject);
  const sentAt = isoAt(draft.receivedAtMillis - 30_000);
  return {
    bodyDownloaded: draft.bodyDownloaded ?? true,
    summary: {
      id: MessageId.make(String(draft.rowId)),
      key,
      conversationId: ConversationId.make(draft.conversationKey),
      accountId: draft.account.id,
      mailboxId: draft.mailbox.id,
      subject,
      from,
      ...listSenderName({
        name: from.name === null ? null : headerDisplayText(from.name),
        address: from.address,
        subject,
      }),
      receivedAt: isoAt(draft.receivedAtMillis),
      snippet: snippetText(text.trim() !== "" ? text : htmlToPlainText(html)).slice(0, 140),
      isRead: draft.isRead,
      isFlagged: draft.isFlagged,
      hasAttachments: attachments.length > 0,
      ...(attachments.some((attachment) => attachment.meta.fileName.endsWith(".ics"))
        ? { hasInvite: true }
        : {}),
      labels: draft.labels,
    },
    sentAt,
    to: draft.to,
    cc: draft.cc ?? [],
    replyTo: [],
    replyHeaders: {
      messageId: key,
      inReplyTo: draft.inReplyTo,
      references: draft.inReplyTo === null ? [] : [draft.inReplyTo],
    },
    html,
    text,
    attachments,
    ...newsletterOffer(draft.from.address),
  };
}

function newsletterOffer(address: string): { readonly unsubscribe?: UnsubscribeOffer } {
  const offer = NEWSLETTER_OFFERS[address];
  return offer === undefined ? {} : { unsubscribe: offer };
}

function extraHtmlFor(isInbox: boolean, index: number): string | undefined {
  if (!isInbox) return undefined;
  if (index === 1) return REMOTE_IMAGE_HTML;
  if (index === 9) return largeHtml();
  return undefined;
}

function ownAddress(account: Account): Address {
  return { name: "Alex Rivera", address: account.identities[0]?.address ?? "alex@example.com" };
}

/** Roles Gmail keeps as real folders; every other Gmail mailbox is a label over All Mail. */
const GMAIL_STORAGE_ROLES = new Set<MailboxRole>(["archive", "trash", "junk", "drafts"]);

/**
 * Where a message filed under `mailbox` is stored, the way Mail's store keeps it: a Gmail message
 * lives in All Mail and carries Inbox, Sent and user labels as labels.
 */
export function placementIn(
  state: Pick<FakeMailState, "accounts" | "mailboxes">,
  mailbox: FakeMailbox,
): { readonly mailboxId: MailboxId; readonly labels: ReadonlyArray<MailboxId> } {
  const account = state.accounts.find((candidate) => candidate.id === mailbox.accountId);
  if (account?.kind !== "gmail" || GMAIL_STORAGE_ROLES.has(mailbox.role)) {
    return { mailboxId: mailbox.id, labels: [] };
  }
  const allMail = state.mailboxes.find(
    (candidate) => candidate.accountId === mailbox.accountId && candidate.role === "archive",
  );
  if (allMail === undefined) return { mailboxId: mailbox.id, labels: [] };
  return { mailboxId: allMail.id, labels: [mailbox.id] };
}

const REMOTE_IMAGE_HTML =
  '<p><img src="https://images.example/newsletter/banner.png" alt="Banner" width="600" height="200"></p><table><tr><td style="background-image:url(https://images.example/newsletter/tile.png)">Weekly picks</td></tr></table>';

/** A newsletter-sized body, about 2 MB of HTML, to keep large messages honest. */
function largeHtml(): string {
  const row =
    '<tr><td style="padding:8px;border-bottom:1px solid #eee">Item</td><td style="padding:8px;text-align:right">12.00</td></tr>';
  return `<table width="100%">${row.repeat(16_000)}</table>`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Made-up mail starts this long ago, so the featured conversations lead every inbox. */
const GENERATED_AFTER_MILLIS = 4 * DAY + 6 * HOUR;

const OWNER_NAME = "Alex Rivera";

export interface FeaturedMessage {
  readonly from: Address | "owner";
  readonly ago: number;
  readonly paragraphs: ReadonlyArray<string>;
  readonly isRead: boolean;
  readonly isFlagged?: boolean;
  readonly files?: MessageDraft["files"];
  /** A calendar invite, written for the time the made-up mailbox is built. */
  readonly invite?: (nowMillis: number) => string;
  readonly cc?: ReadonlyArray<Address>;
  readonly extraHtml?: string;
  /** A second, unread copy in the On My Mac trash, the way a send through Mail leaves one. */
  readonly trashCopy?: boolean;
}

export interface FeaturedConversation {
  readonly subject: string;
  readonly messages: ReadonlyArray<FeaturedMessage>;
}

/** `YYYYMMDD` for the day `daysAhead` after `nowMillis`, in UTC. */
function calendarDay(nowMillis: number, daysAhead: number): string {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(nowMillis + daysAhead * DAY));
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${parts.year}${month}${day}`;
}

/** The weekday after `nowMillis` that is `weekday` (Sunday 0), at least two days out. */
function daysUntil(nowMillis: number, weekday: number): number {
  const today = DateTime.toPartsUtc(DateTime.makeUnsafe(nowMillis)).weekDay;
  const ahead = (weekday - today + 7) % 7;
  return ahead < 2 ? ahead + 7 : ahead;
}

function calendarText(lines: ReadonlyArray<string>): string {
  return [...lines, ""].join("\r\n");
}

const LONDON_ZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/London",
  "BEGIN:STANDARD",
  "DTSTART:19701025T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:19700329T010000",
  "TZOFFSETFROM:+0000",
  "TZOFFSETTO:+0100",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
];

function designSyncInvite(nowMillis: number): string {
  const day = calendarDay(nowMillis, daysUntil(nowMillis, 4));
  return calendarText([
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "PRODID:Microsoft Exchange Server 2010",
    "VERSION:2.0",
    ...LONDON_ZONE,
    "BEGIN:VEVENT",
    "ORGANIZER;CN=Priya Natarajan:mailto:priya@example.net",
    "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Alex Rivera:mailto:alex.rivera@example.com",
    "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Grace Liu:mailto:grace.liu@example.com",
    "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Marcus Lindqvist:mailto:marcus.l@example.net",
    "ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Hannah Okafor:mailto:hannah.okafor@example.com",
    "ATTENDEE;CUTYPE=ROOM;PARTSTAT=ACCEPTED;CN=Large room:mailto:large-room@example.net",
    "RRULE:FREQ=WEEKLY;BYDAY=TH",
    "UID:fake-design-sync@example.net",
    "SUMMARY;LANGUAGE=en-GB:Beacon design sync",
    `DTSTART;TZID=Europe/London:${day}T100000`,
    `DTEND;TZID=Europe/London:${day}T113000`,
    "LOCATION:Microsoft Teams Meeting",
    "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting_fake%40thread.v2/0",
    "SEQUENCE:0",
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

function offsiteCancellation(nowMillis: number): string {
  const ahead = daysUntil(nowMillis, 1) + 7;
  return calendarText([
    "BEGIN:VCALENDAR",
    "METHOD:CANCEL",
    "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    `DTSTART;VALUE=DATE:${calendarDay(nowMillis, ahead)}`,
    `DTEND;VALUE=DATE:${calendarDay(nowMillis, ahead + 2)}`,
    "ORGANIZER;CN=Grace Liu:mailto:grace.liu@example.com",
    "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Grace Liu:mailto:grace.liu@example.com",
    "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Alex Rivera:mailto:alex.rivera@example.com",
    "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=TENTATIVE;CN=Priya Natarajan:mailto:priya@example.net",
    "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN=Tomás Ferreira:mailto:tomas@example.org",
    "UID:fake-atlas-offsite@google.com",
    "SUMMARY:Atlas team offsite",
    "LOCATION:Harbour House\\, 12 Quay Street",
    "SEQUENCE:2",
    "STATUS:CANCELLED",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

function standupCancellation(nowMillis: number): string {
  const day = calendarDay(nowMillis, daysUntil(nowMillis, 3));
  return calendarText([
    "BEGIN:VCALENDAR",
    "METHOD:CANCEL",
    "PRODID:Microsoft Exchange Server 2010",
    "VERSION:2.0",
    ...LONDON_ZONE,
    "BEGIN:VEVENT",
    "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN=Alex Rivera:mailto:alex.rivera@example.com",
    "RRULE:FREQ=WEEKLY;BYDAY=WE",
    "UID:fake-platform-standup@example.net",
    "SUMMARY;LANGUAGE=en-GB:Platform standup",
    `DTSTART;TZID=Europe/London:${day}T093000`,
    `DTEND;TZID=Europe/London:${day}T094500`,
    "LOCATION:Microsoft Teams Meeting",
    "X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting_standup%40thread.v2/0",
    "SEQUENCE:3",
    "STATUS:CANCELLED",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

function tripPlanningReply(nowMillis: number): string {
  const day = calendarDay(nowMillis, daysUntil(nowMillis, 2));
  return calendarText([
    "BEGIN:VCALENDAR",
    "METHOD:REPLY",
    "PRODID:Microsoft Exchange Server 2010",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "ATTENDEE;PARTSTAT=ACCEPTED;CN=Hannah Okafor:mailto:hannah.okafor@example.com",
    "UID:fake-lisbon-planning@rivera.example",
    "SUMMARY;LANGUAGE=en-GB:Accepted: Lisbon trip planning",
    `DTSTART:${day}T170000Z`,
    `DTEND:${day}T173000Z`,
    "LOCATION:https://meet.google.com/abc-defg-hij",
    "SEQUENCE:0",
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

const LENA: Address = { name: "Lena Fischer", address: "lena.fischer@fastpost.example" };
const MARTA: Address = { name: "Marta Rossi", address: "marta@ledger.example" };
const CLAIRE: Address = { name: "Moreau, Claire", address: "claire.moreau@harbour.example" };
const JONAS: Address = { name: "Bauer, Jonas", address: "jonas.bauer@harbour.example" };

/** A reply Maildust sent: its signature and the quoted message, in the markup the app writes. */
const SENT_REPLY_QUOTE =
  '<br><div><div>Best,</div><div>Personal</div></div><br><div>On Tue, Dec 1, 2026, 4:35 PM, Marta Rossi &lt;marta@ledger.example&gt; wrote:</div><blockquote type="cite" style="margin:0 0 0 0.8ex;border-left:1px solid #ccc;padding-left:1ex"><div dir="ltr">Hi Alex<div><br></div><div>Yes, I checked the invoice and the details on it are for my offshore account.</div><div>I have reissued it with the local account.</div><div><br></div><div>Apologies and thank you.</div><div>Marta</div><div><br></div><div><br></div><div><br></div></div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, 1 Dec 2026 at 13:26, Alex Rivera &lt;alex.rivera@example.com&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div>Hi Marta,<div><br></div><div>Do you have a local bank account?</div></div></blockquote></div></blockquote>';
const TOMAS: Address = { name: "Tomás Ferreira", address: "tomas@example.org" };
const HANNAH: Address = { name: "Hannah Okafor", address: "hannah.okafor@example.com" };

/**
 * The conversations the approved design shows, newest first, so the made-up inbox opens looking
 * like it. Each one sits in the Personal inbox; a message from the owner sits in Sent.
 */
/** A bank notice that ships its own light and dark variants, from the dark theme issue. */
const TRANSFER_NOTICE_HTML = `<!doctype html>
<html>
<head>
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style type="text/css">
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  .logo .logo-design-revamp-light, .logo .logo-design-revamp-dark { display: none !important; }
  :root .logo .logo-design-revamp-fallback { display: none !important; }
  :root .logo .logo-design-revamp-light { display: block !important; }
  .logo-business-name { font-size: 12px !important; color: #717173 !important; }
  @media (prefers-color-scheme: dark) {
    :root .logo .logo-design-revamp-light { display: none !important; }
    :root .logo .logo-design-revamp-dark { display: block !important; }
    .title-title h1 { color: #FFFFFF !important; }
    .detailsCells { background-color: #262626 !important; }
    .detailsCells, .detailsCells .detailsCells-value div { color: #FFFFFF !important; }
    :root .detailsCells { background-color: rgba(255, 255, 255, 0.05) !important; }
    .detailsCells .detailsCells-title div { color: #A1A1A3 !important; }
  }
  [data-ogsc] .detailsCells .detailsCells-value div { color: #FFFFFF !important; }
</style>
</head>
<body style="margin:0;background:#FFFFFF;">
<div style="max-width:600px;margin:0 auto;font-family:Inter,-apple-system,Arial,sans-serif;">
  <table class="logo" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr>
      <td style="vertical-align:top;width:50%;padding:24px;">
        <img class="logo-image logo-design-revamp-fallback" alt="" style="max-height:28px;display:block;border:0" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='150' height='28'%3E%3Crect width='150' height='28' fill='%23000'/%3E%3Ctext x='8' y='19' fill='%23fff' font-family='Arial' font-size='14'%3EACME Bank%3C/text%3E%3C/svg%3E">
        <img class="logo-image logo-design-revamp-light" alt="" style="max-height:16px;display:none;border:0" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='90' height='16'%3E%3Ctext x='0' y='13' fill='%23000' font-family='Arial' font-size='14'%3EACME Bank%3C/text%3E%3C/svg%3E">
        <img class="logo-image logo-design-revamp-dark" alt="" style="max-height:16px;display:none;border:0" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='90' height='16'%3E%3Ctext x='0' y='13' fill='%23fff' font-family='Arial' font-size='14'%3EACME Bank%3C/text%3E%3C/svg%3E">
      </td>
      <td class="logo-business-name" style="vertical-align:middle;width:50%;text-align:right;padding:24px;">EXAMPLE COMPANY LTD</td>
    </tr>
  </table>
  <div class="title" style="padding:0 24px;">
    <div class="title-title" style="padding-bottom:16px;">
      <div style="font-size:13px;color:#000000;">
        <h1 style="margin:0;font-size:32px;font-weight:500;color:#191C1F;line-height:1.125;">EXAMPLE COMPANY LTD has sent you a transfer</h1>
      </div>
    </div>
  </div>
  <div class="text" style="padding:0 24px;">
    <p style="margin:0;padding:8px 0;font-size:16px;color:#191C1F;">Hi,</p>
    <p style="margin:0;padding:8px 0;font-size:16px;color:#191C1F;">You've been sent USD100.00. It's expected to arrive by 01/01/2027.</p>
  </div>
  <div class="detailsCells" style="margin:8px 24px;background-color:#F4F5F6;color:#191C1F;border-radius:16px;padding:16px;">
    <div class="detailsCells-row" style="padding-bottom:16px;">
      <div class="detailsCells-title"><div style="color:#717173;font-size:16px;">Sender:</div></div>
      <div class="detailsCells-value"><div style="color:#000000;font-size:16px;">Example Company Ltd</div></div>
    </div>
    <div class="detailsCells-row" style="padding-bottom:16px;">
      <div class="detailsCells-title"><div style="color:#717173;font-size:16px;">Amount:</div></div>
      <div class="detailsCells-value"><div style="color:#000000;font-size:16px;">USD100.00</div></div>
    </div>
    <div class="detailsCells-row">
      <div class="detailsCells-title"><div style="color:#717173;font-size:16px;">Expected by:</div></div>
      <div class="detailsCells-value"><div style="color:#000000;font-size:16px;">01/01/2027</div></div>
    </div>
  </div>
</div>
</body>
</html>`;

const FEATURED: ReadonlyArray<FeaturedConversation> = [
  {
    subject: "Beacon design sync",
    messages: [
      {
        from: { name: "Priya Natarajan", address: "priya@example.net" },
        ago: 35 * MINUTE,
        isRead: false,
        invite: designSyncInvite,
        paragraphs: [
          "A short weekly check-in on the Beacon designs while the prototype settles.",
          "Priya",
        ],
      },
    ],
  },
  {
    subject: "Accepted: Lisbon trip planning",
    messages: [
      {
        from: HANNAH,
        ago: 2 * HOUR + 40 * MINUTE,
        isRead: true,
        invite: tripPlanningReply,
        paragraphs: ["Hannah Okafor has accepted this invitation."],
      },
    ],
  },
  {
    subject: "Canceled: Platform standup",
    messages: [
      {
        from: { name: "Marcus Lindqvist", address: "marcus.l@example.net" },
        ago: 4 * HOUR + 10 * MINUTE,
        isRead: true,
        invite: standupCancellation,
        paragraphs: ["The standup is off while the team is at the offsite."],
      },
    ],
  },
  {
    subject: "Canceled event: Atlas team offsite",
    messages: [
      {
        from: { name: "Grace Liu", address: "grace.liu@example.com" },
        ago: 5 * HOUR + 20 * MINUTE,
        isRead: true,
        invite: offsiteCancellation,
        paragraphs: [
          "This event has been cancelled. We will find another date once the launch is behind us.",
          "Grace",
        ],
      },
    ],
  },
  {
    subject: "Lease renewal for March",
    messages: [
      {
        from: "owner",
        ago: 3 * DAY + 2 * HOUR,
        isRead: true,
        paragraphs: [
          "Could you ask the landlord whether the rent stays the same next year?",
          "Alex",
        ],
      },
      {
        from: LENA,
        ago: 7 * MINUTE,
        isRead: false,
        isFlagged: true,
        files: [{ fileName: "Lease draft 2027.pdf", mimeType: "application/pdf", size: 188_416 }],
        paragraphs: [
          "Hi Alex,",
          "Good news. The landlord agreed to the same rent for another year, starting on the first of March. Nothing else in the contract changes, apart from the notice period, which goes from two months to three.",
          "I attached the draft so you can read it before Friday. If it looks right to you, sign the last page and send it back and I will take it from there.",
          "Lena",
        ],
        extraHtml:
          '<p>Questions about the deposit go to <a href="mailto:deposits+lease@fastpost.example">deposits+lease@fastpost.example</a>.</p>',
      },
    ],
  },
  {
    subject: "Dinner on Saturday?",
    messages: [
      {
        from: TOMAS,
        ago: 6 * HOUR,
        isRead: true,
        cc: [HANNAH],
        paragraphs: ["Are you two free on Saturday? We could finally try somewhere new.", "Tomás"],
      },
      {
        from: HANNAH,
        ago: 4 * HOUR,
        isRead: true,
        cc: [TOMAS],
        paragraphs: ["Saturday works for us. Anywhere but the pizza place.", "Hannah"],
      },
      {
        from: TOMAS,
        ago: 1 * HOUR + 50 * MINUTE,
        isRead: false,
        cc: [HANNAH],
        paragraphs: [
          "We are thinking of the new place on Harbour Street, around seven. They take bookings for four.",
          "Tomás",
        ],
      },
    ],
  },
  {
    subject: "Design review moved to 3pm",
    messages: [
      {
        from: { name: "Priya Natarajan", address: "priya@example.net" },
        ago: 5 * HOUR,
        isRead: true,
        paragraphs: ["Heads up, the review is now at three in the usual room.", "Priya"],
      },
    ],
  },
  {
    subject: "Membership renewal",
    messages: [
      {
        from: { name: "Riverside Climbing", address: "hello@riverside.example" },
        ago: 5 * HOUR + 47 * MINUTE,
        isRead: true,
        paragraphs: [
          "Your membership renews at the end of the month.",
          "Reply to this message if you would like to pause it over the holidays.",
        ],
      },
    ],
  },
  {
    subject: "Order 48213 has shipped",
    messages: [
      {
        from: { name: "Juniper Books", address: "orders@juniper.example" },
        ago: 8 * HOUR + 35 * MINUTE,
        isRead: true,
        paragraphs: [
          "Three books are on their way and should arrive by Thursday.",
          "Track the parcel with UPS: 1Z999AA10123456784.",
        ],
      },
    ],
  },
  {
    subject: "Atlas launch checklist",
    messages: [
      {
        from: { name: "Grace Liu", address: "grace.liu@example.com" },
        ago: 1 * DAY + 2 * HOUR,
        isRead: true,
        files: [{ fileName: "Atlas checklist.pdf", mimeType: "application/pdf", size: 96_256 }],
        paragraphs: ["Here is the latest list for the launch. Two items are still open.", "Grace"],
      },
    ],
  },
  {
    subject: "Invoice 2027-014",
    messages: [
      {
        from: { name: "Marco Bianchi", address: "marco@bianchi.example" },
        ago: 1 * DAY + 5 * HOUR,
        isRead: true,
        isFlagged: true,
        files: [{ fileName: "Invoice 2027-014.pdf", mimeType: "application/pdf", size: 61_440 }],
        paragraphs: [
          "Attached is the invoice for February, with the usual thirty days to pay.",
          "Marco",
        ],
      },
    ],
  },
  {
    subject: "Your booking is confirmed",
    messages: [
      {
        from: { name: "Northwind Air", address: "itinerary@northwind.example" },
        ago: 3 * DAY,
        isRead: true,
        paragraphs: [
          "Lisbon to Amsterdam on 14 March, leaving at 9:40 in the morning. Your seat is 14C.",
        ],
      },
    ],
  },
  {
    subject: "Photos from the weekend",
    messages: [
      {
        from: { name: "Anika Sørensen", address: "anika@example.org" },
        ago: 3 * DAY + 4 * HOUR,
        isRead: true,
        files: [{ fileName: "Weekend.zip", mimeType: "application/zip", size: 2_411_724 }],
        paragraphs: ["I finally went through them. Here are the ones worth keeping.", "Anika"],
      },
    ],
  },
  {
    subject: "Coffee next week?",
    messages: [
      {
        from: { name: "Elif Kaya", address: "elif.kaya@example.com" },
        ago: 4 * DAY,
        isRead: true,
        paragraphs: ["I am in town from Tuesday. Coffee one morning?", "Elif"],
      },
    ],
  },
  {
    subject: "Keys for the flat",
    messages: [
      {
        from: "owner",
        ago: 9 * DAY,
        isRead: true,
        paragraphs: ["Hi Lena,", "Could I pick up the spare keys on Thursday evening?", "Alex"],
      },
      {
        from: LENA,
        ago: 8 * DAY + 20 * HOUR,
        isRead: true,
        paragraphs: ["Thursday is fine, any time after six.", "Lena"],
      },
      {
        from: "owner",
        ago: 8 * DAY + 18 * HOUR,
        isRead: true,
        paragraphs: ["Hi Lena,", "Perfect, I will come by around seven.", "Alex"],
      },
      {
        from: "owner",
        ago: 7 * DAY,
        isRead: true,
        paragraphs: ["Hi Lena,", "Got them, thank you. I will bring them back next week.", "Alex"],
      },
    ],
  },
  {
    subject: "Your Atlas sign-in code",
    messages: [
      {
        from: { name: "Atlas", address: "no-reply@atlas.example" },
        ago: 4 * DAY + 2 * HOUR,
        isRead: false,
        paragraphs: [
          "Your sign-in code is 482913.",
          "It expires in ten minutes. If you did not ask for it, you can ignore this message.",
        ],
      },
    ],
  },
  {
    subject: "Confirm your email address",
    messages: [
      {
        from: { name: "Atlas", address: "no-reply@atlas.example" },
        ago: 4 * DAY + 3 * HOUR,
        isRead: true,
        paragraphs: ["Welcome to Atlas. One more step and your account is ready."],
        extraHtml: '<p><a href="https://atlas.example/verify?token=fake">Verify email</a></p>',
      },
    ],
  },
  {
    subject: "Invoice",
    messages: [
      {
        from: MARTA,
        ago: 4 * DAY + 3 * HOUR + 50 * MINUTE,
        isRead: true,
        paragraphs: [
          "Dear Alex",
          "Please find attached the invoice for the tax services provided.",
          "Kind regards",
          "Marta Rossi",
        ],
        files: [{ fileName: "Invoice October.pdf", mimeType: "application/pdf", size: 48_000 }],
      },
      {
        from: "owner",
        ago: 4 * DAY + 3 * HOUR + 45 * MINUTE,
        isRead: true,
        paragraphs: [],
        extraHtml: "<div><br></div>",
      },
      {
        from: MARTA,
        ago: 4 * DAY + 3 * HOUR + 30 * MINUTE,
        isRead: true,
        paragraphs: [
          "Hi Alex",
          "Yes, I checked the invoice and the details on it are for my offshore account. I have reissued it with the local account.",
          "Apologies and thank you.",
          "Marta",
        ],
      },
      {
        from: "owner",
        ago: 4 * DAY + 3 * HOUR + 25 * MINUTE,
        isRead: true,
        paragraphs: ["Hi Marta,", "Sorry for the delay, the payment has been made."],
        extraHtml: SENT_REPLY_QUOTE,
        trashCopy: true,
      },
    ],
  },
  {
    subject: "RS-განცხადებები",
    messages: [
      {
        from: {
          name: "=?utf8?Q? =E1=83=A8=E1=83=94=E1=83=9B=E1=83=9D=E1=83=A1=E1=83=90=E1=83?==?utf8?Q?=95=E1=83=9A=E1=83=94=E1=83=91=E1=83=98=E1=83=A1=20=E1=83=A1=E1=83?==?utf8?Q?=90=E1=83=9B=E1=83=A1=E1=83=90=E1=83=AE=E1=83=A3=E1=83=A0=E1=83=98?=",
          address: "no-reply@revenue.example",
        },
        ago: 4 * DAY + 3 * HOUR + 20 * MINUTE,
        isRead: true,
        paragraphs: ["A new notice is waiting in your revenue service account."],
      },
    ],
  },
  {
    subject: "Your order has shipped",
    messages: [
      {
        from: { name: "=?UTF8?b?0JDQvdC90LAg0J/QtdGC0YDQvtCy0LA=?=", address: "anna@shop.example" },
        ago: 4 * DAY + 3 * HOUR + 15 * MINUTE,
        isRead: true,
        paragraphs: ["Your order is on its way and should arrive on Friday."],
      },
    ],
  },
  {
    subject: "Studio booking",
    messages: [
      {
        from: {
          name: "=?iso-8859-1?q?Andr=E9?= =?ISO-8859-1?Q?_M=FCller?=",
          address: "andre@studio.example",
        },
        ago: 4 * DAY + 3 * HOUR + 10 * MINUTE,
        isRead: true,
        paragraphs: ["The studio is yours from nine on Saturday."],
      },
    ],
  },
  {
    subject: "=?UTF-8?Q?=F0=9F=8E=89 Your Atlas invoice is ready?=",
    messages: [
      {
        from: {
          name: "=?Utf-8?Q?Zo=C3=AB_?= =?utf-8?q?Ch=C3=A2telet?=",
          address: "zoe@atlas.example",
        },
        ago: 4 * DAY + 3 * HOUR + 5 * MINUTE,
        isRead: true,
        paragraphs: ["Your invoice for November is ready to download."],
      },
    ],
  },
  {
    subject: "Post live meeting minutes",
    messages: [
      {
        from: CLAIRE,
        ago: 4 * DAY + 3 * HOUR + 4 * MINUTE,
        isRead: true,
        cc: [JONAS],
        paragraphs: ["Hi Alex,", "The minutes from this morning are below.", "Claire"],
      },
      {
        from: "owner",
        ago: 4 * DAY + 3 * HOUR + 3 * MINUTE,
        isRead: true,
        cc: [JONAS],
        paragraphs: ["Hi Claire,", "Thank you, these look right to me.", "Alex"],
      },
      {
        from: JONAS,
        ago: 4 * DAY + 3 * HOUR + 2 * MINUTE,
        isRead: true,
        cc: [CLAIRE],
        paragraphs: ["Hi both,", "Agreed, I will send them round.", "Jonas"],
      },
    ],
  },
  {
    subject: "You've been sent a transfer",
    messages: [
      {
        from: { name: "Acme Bank", address: "notifications@acme-bank.example" },
        ago: 4 * DAY + 3 * HOUR + MINUTE,
        isRead: true,
        paragraphs: [],
        extraHtml: TRANSFER_NOTICE_HTML,
      },
    ],
  },
];

function featuredFiles(
  featured: FeaturedMessage,
  nowMillis: number,
): NonNullable<MessageDraft["files"]> {
  const files = featured.files ?? [];
  if (featured.invite === undefined) return files;
  const content = featured.invite(nowMillis);
  return [
    ...files,
    { fileName: "invite.ics", mimeType: "text/calendar", size: content.length, content },
  ];
}

function addFeatured(
  state: Pick<FakeMailState, "accounts" | "mailboxes">,
  messages: Map<MessageId, FakeMessage>,
  random: Random,
  firstRowId: number,
  nowMillis: number,
): number {
  let rowId = firstRowId;
  const account = state.accounts.find(
    (candidate) => candidate.id === AccountId.make("acct-personal"),
  );
  const inbox = state.mailboxes.find(
    (mailbox) => mailbox.accountId === account?.id && mailbox.role === "inbox",
  );
  const sent = state.mailboxes.find(
    (mailbox) => mailbox.accountId === account?.id && mailbox.role === "sent",
  );
  if (account === undefined || inbox === undefined || sent === undefined) return rowId;
  const owner: Address = { name: OWNER_NAME, address: account.identities[0]?.address ?? "" };
  for (const conversation of [...FEATURED, ...ATTACHMENT_CONVERSATIONS]) {
    rowId += 1;
    const conversationKey = `conv-featured-${rowId}`;
    let lastKey: string | null = null;
    for (const [index, featured] of conversation.messages.entries()) {
      if (index > 0) rowId += 1;
      const fromOwner = featured.from === "owner";
      const from = featured.from === "owner" ? owner : featured.from;
      const firstOther = conversation.messages.find((message) => message.from !== "owner")?.from;
      const to =
        fromOwner && firstOther !== undefined && firstOther !== "owner" ? [firstOther] : [owner];
      const mailbox = fromOwner ? sent : inbox;
      const placement = placementIn(state, mailbox);
      const storage =
        state.mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? mailbox;
      const message = buildMessage(random, {
        rowId,
        account,
        mailbox: storage,
        labels: placement.labels,
        from,
        to,
        cc: featured.cc ?? [],
        subject: conversation.subject,
        body: featured.paragraphs.find((paragraph) => !paragraph.startsWith("Hi ")) ?? "",
        paragraphs: featured.paragraphs,
        files: featuredFiles(featured, nowMillis),
        ...(featured.extraHtml === undefined ? {} : { extraHtml: featured.extraHtml }),
        receivedAtMillis: nowMillis - featured.ago,
        conversationKey,
        inReplyTo: lastKey,
        isRead: featured.isRead,
        isFlagged: featured.isFlagged ?? false,
        attachmentCount: 0,
        attachmentsDownloaded: true,
      });
      messages.set(message.summary.id, message);
      lastKey = message.summary.key;
      const localTrash = state.mailboxes.find(
        (candidate) =>
          candidate.accountId === AccountId.make("on-my-mac") && candidate.role === "trash",
      );
      if (featured.trashCopy === true && localTrash !== undefined) {
        rowId += 1;
        const copy: FakeMessage = {
          ...message,
          summary: {
            ...message.summary,
            id: MessageId.make(String(rowId)),
            accountId: localTrash.accountId,
            mailboxId: localTrash.id,
            labels: [],
            isRead: false,
          },
        };
        messages.set(copy.summary.id, copy);
      }
    }
  }
  return rowId;
}

const NOAH: Address = { name: "Noah Berger", address: "noah@harbour.example" };

interface OddMessage {
  readonly accountId: string;
  readonly role: MailboxRole;
  readonly from: Address;
  readonly subject: string;
  readonly paragraphs: ReadonlyArray<string>;
  readonly extraHtml?: string;
  readonly ago: number;
  readonly isRead: boolean;
  readonly conversation: string;
  readonly cc?: ReadonlyArray<Address>;
  readonly plainText?: string;
}

/**
 * Mail that tests how trash and quotes are shown: a conversation that lives in a trash, a reply
 * with a short last line above its quote, a body that is only a quote, a sender name with
 * direction overrides, and names written with commas.
 */
const ODD_MESSAGES: ReadonlyArray<OddMessage> = [
  ...[3, 2, 1].map((index) => ({
    accountId: "acct-work",
    role: "trash" as const,
    from: index === 2 ? ({ name: OWNER_NAME, address: "a.rivera@example.net" } as Address) : NOAH,
    subject: index === 3 ? "Old offsite plans" : "Re: Old offsite plans",
    paragraphs: [`Offsite plans, message ${4 - index} of 3.`],
    ago: 4 * DAY + 2 * HOUR + index * MINUTE,
    isRead: true,
    conversation: "conv-odd-trash",
  })),
  {
    accountId: "acct-personal",
    role: "inbox",
    from: LENA,
    subject: "Re: Lease questions",
    paragraphs: [],
    extraHtml:
      '<div>I have answered your questions below.</div><div>Thanks!</div><blockquote type="cite"><div>Can I paint the hallway?</div></blockquote>',
    ago: 4 * DAY + 2 * HOUR + 40 * MINUTE,
    isRead: true,
    conversation: "conv-odd-thanks",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: LENA,
    subject: "Fwd: Building notice",
    paragraphs: [],
    extraHtml:
      '<blockquote type="cite"><div>The water will be off on Thursday from nine to noon.</div></blockquote>',
    ago: 4 * DAY + 2 * HOUR + 45 * MINUTE,
    isRead: true,
    conversation: "conv-odd-only-quote",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: LENA,
    subject: "Fwd: Meter reading",
    paragraphs: [],
    plainText: "\n> The meter will be read on Friday morning.\n> Please leave the gate open.",
    ago: 4 * DAY + 2 * HOUR + 46 * MINUTE,
    isRead: true,
    conversation: "conv-odd-plain-quote",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: LENA,
    subject: "Re: Painting the hallway",
    paragraphs: [],
    plainText:
      "Answers below.\n\nOn Tue, Dec 1, 2026, Alex Rivera <alex.rivera@example.com> wrote:\n> Can I paint the hallway?\n> Any colour?\n\nYes, any colour you like, as long as it goes back to white when you move out.\n\nLena",
    ago: 4 * DAY + 2 * HOUR + 48 * MINUTE,
    isRead: true,
    conversation: "conv-odd-plain-reply-below",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: {
      name: "=?utf-8?Q?Records_Office_=E2=80=8F(Archive)?=",
      address: UNKNOWN_SENDER_ADDRESS,
    },
    subject: "Archived statement",
    paragraphs: ["Your archived statement for October."],
    ago: 4 * DAY + 2 * HOUR + 49 * MINUTE,
    isRead: true,
    conversation: "conv-odd-no-address",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: NOAH,
    subject: "Re: Rollout notes",
    paragraphs: [],
    extraHtml:
      '<p>Notes from the rollout call are below.</p><div>On the 2026 rollout, at 9:30 our QA lead &lt;qa@example.com&gt; wrote:</div><blockquote type="cite"><div>Please check the staging build first.</div></blockquote>',
    ago: 4 * DAY + 2 * HOUR + 47 * MINUTE,
    isRead: true,
    conversation: "conv-odd-rollout",
  },
  {
    accountId: "acct-personal",
    role: "inbox",
    from: {
      name: "=?utf-8?Q?Support_=E2=80=AEmoc.lapyap=E2=80=AC?=",
      address: "support@lookalike.example",
    },
    subject: "=?utf-8?Q?Your_account=E2=80=8F=0A_needs_attention?=",
    paragraphs: ["Please confirm your account."],
    ago: 4 * DAY + 2 * HOUR + 50 * MINUTE,
    isRead: true,
    conversation: "conv-odd-override",
  },
  ...[
    { name: "Jane Smith, Jr.", address: "jane.smith@harbour.example" },
    { name: "Acme, Inc.", address: "billing@acme.example" },
    { name: "Okafor, Hannah", address: "hannah.okafor@harbour.example" },
    { name: "Sharma, प्रिया", address: "priya.sharma@harbour.example" },
  ].map((from, index) => ({
    accountId: "acct-personal",
    role: "inbox" as const,
    from,
    subject: index === 0 ? "Supplier review" : "Re: Supplier review",
    paragraphs: [`Supplier review notes, part ${index + 1}.`],
    ago: 4 * DAY + 2 * HOUR + (55 - index) * MINUTE,
    isRead: true,
    conversation: "conv-odd-commas",
  })),
];

function addOddMessages(
  state: Pick<FakeMailState, "accounts" | "mailboxes">,
  messages: Map<MessageId, FakeMessage>,
  random: Random,
  firstRowId: number,
  nowMillis: number,
): number {
  let rowId = firstRowId;
  for (const odd of ODD_MESSAGES) {
    const account = state.accounts.find(
      (candidate) => candidate.id === AccountId.make(odd.accountId),
    );
    const mailbox = state.mailboxes.find(
      (candidate) => candidate.accountId === account?.id && candidate.role === odd.role,
    );
    if (account === undefined || mailbox === undefined) continue;
    rowId += 1;
    const placement = placementIn(state, mailbox);
    const storage =
      state.mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? mailbox;
    const message = buildMessage(random, {
      rowId,
      account,
      mailbox: storage,
      labels: placement.labels,
      from: odd.from,
      to: [ownAddress(account)],
      cc: odd.cc ?? [],
      subject: odd.subject,
      body: odd.paragraphs[0] ?? "",
      paragraphs: odd.paragraphs,
      ...(odd.extraHtml === undefined ? {} : { extraHtml: odd.extraHtml }),
      ...(odd.plainText === undefined ? {} : { plainText: odd.plainText }),
      receivedAtMillis: nowMillis - odd.ago,
      conversationKey: odd.conversation,
      inReplyTo: null,
      isRead: odd.isRead,
      isFlagged: false,
      attachmentCount: 0,
      attachmentsDownloaded: true,
    });
    messages.set(message.summary.id, message);
  }
  return rowId;
}

const BULK_SENDER: Address = { name: "Build bot", address: "builds@ci.example" };
const BULK_MESSAGES = 1_200;

/**
 * A sender with far more inbox mail than one action carries, each message its own conversation,
 * so sweeping a sender has to go in batches. The newest sits just below the featured mail.
 */
function addBulkSender(
  state: Pick<FakeMailState, "accounts" | "mailboxes">,
  messages: Map<MessageId, FakeMessage>,
  random: Random,
  firstRowId: number,
  nowMillis: number,
): number {
  let rowId = firstRowId;
  const account = state.accounts.find((candidate) => candidate.id === AccountId.make("acct-work"));
  const inbox = state.mailboxes.find(
    (mailbox) => mailbox.accountId === account?.id && mailbox.role === "inbox",
  );
  if (account === undefined || inbox === undefined) return rowId;
  for (let index = 0; index < BULK_MESSAGES; index += 1) {
    rowId += 1;
    const placement = placementIn(state, inbox);
    const storage =
      state.mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? inbox;
    const message = buildMessage(random, {
      rowId,
      account,
      mailbox: storage,
      labels: placement.labels,
      from: BULK_SENDER,
      to: [ownAddress(account)],
      subject: `Build ${4800 - index} passed on main`,
      body: "The nightly build on main finished with every check passing.",
      paragraphs: ["The nightly build on main finished with every check passing."],
      receivedAtMillis: nowMillis - 4 * DAY - 4 * HOUR - index * 37 * MINUTE,
      conversationKey: `conv-bulk-${rowId}`,
      inReplyTo: null,
      isRead: true,
      isFlagged: false,
      attachmentCount: 0,
      attachmentsDownloaded: true,
    });
    messages.set(message.summary.id, message);
  }
  return rowId;
}

const RIVERSIDE: Address = { name: "Riverside Climbing", address: "hello@riverside.example" };

function weekdayName(epochMillis: number): string {
  return DateTime.formatLocal(DateTime.makeUnsafe(epochMillis), {
    weekday: "long",
    locale: "en-US",
  });
}

function monthDayName(epochMillis: number): string {
  return DateTime.formatLocal(DateTime.makeUnsafe(epochMillis), {
    month: "long",
    day: "numeric",
    locale: "en-US",
  });
}

/**
 * Mail that states a deadline, dated from now so it always reads right: a renewal due three days
 * out, which offers "Before it is due", and an RSVP due tomorrow, which is too close to offer it.
 */
function addDeadlineMail(
  state: Pick<FakeMailState, "accounts" | "mailboxes">,
  messages: Map<MessageId, FakeMessage>,
  random: Random,
  firstRowId: number,
  nowMillis: number,
): number {
  let rowId = firstRowId;
  const account = state.accounts.find(
    (candidate) => candidate.id === AccountId.make("acct-personal"),
  );
  const inbox = state.mailboxes.find(
    (mailbox) => mailbox.accountId === account?.id && mailbox.role === "inbox",
  );
  if (account === undefined || inbox === undefined) return rowId;
  const placement = placementIn(state, inbox);
  const storage =
    state.mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? inbox;
  const owner = ownAddress(account);
  const dueMillis = nowMillis + 3 * DAY;
  const drafts = [
    {
      from: RIVERSIDE,
      subject: `Renew by ${weekdayName(dueMillis)} to keep your rate`,
      paragraphs: [
        "Hi Alex,",
        `Your membership ends on ${weekdayName(dueMillis)}, ${monthDayName(dueMillis)}. Renew before then and your rate stays at €38 a month for another year.`,
        `After ${weekdayName(dueMillis)} the standard rate of €46 applies. It takes a minute from your account page.`,
        "See you on the wall,",
        "Riverside Climbing",
      ],
      ago: 2 * MINUTE,
      isRead: false,
    },
    {
      from: HANNAH,
      subject: "Team dinner",
      paragraphs: [
        "Hi Alex,",
        "We are booking the long table at Harbour Street. Please RSVP by tomorrow so I can confirm numbers.",
        "Hannah",
      ],
      ago: 50 * MINUTE,
      isRead: true,
    },
  ];
  for (const draft of drafts) {
    rowId += 1;
    const message = buildMessage(random, {
      rowId,
      account,
      mailbox: storage,
      labels: placement.labels,
      from: draft.from,
      to: [owner],
      subject: draft.subject,
      body: draft.paragraphs[1] ?? "",
      paragraphs: draft.paragraphs,
      receivedAtMillis: nowMillis - draft.ago,
      conversationKey: `conv-deadline-${rowId}`,
      inReplyTo: null,
      isRead: draft.isRead,
      isFlagged: false,
      attachmentCount: 0,
      attachmentsDownloaded: true,
    });
    messages.set(message.summary.id, message);
  }
  return rowId;
}

/** Builds the made-up mailbox: three accounts, their mailboxes and a few hundred messages. */
export function makeFakeSeed(nowMillis: number): FakeMailState {
  const random = new Random(0x5eed);
  const accounts = ACCOUNT_SEEDS.map((seed) => seed.account);
  const mailboxes: Array<FakeMailbox> = [];
  for (const seed of ACCOUNT_SEEDS) {
    for (const mailboxSeed of seed.mailboxes) {
      mailboxes.push({
        id: mailboxIdFor(seed.account.id, mailboxSeed.path),
        accountId: seed.account.id,
        path: mailboxSeed.path,
        displayName: mailboxSeed.path.at(-1) ?? "",
        role: mailboxSeed.role,
      });
    }
  }

  const messages = new Map<MessageId, FakeMessage>();
  let rowId = 1000;
  for (const account of accounts) {
    const accountMailboxes = mailboxes.filter((mailbox) => mailbox.accountId === account.id);
    const otherMailboxes = accountMailboxes.filter((mailbox) => mailbox.role === "other");
    const seed = ACCOUNT_SEEDS.find((candidate) => candidate.account.id === account.id);
    const accountShare = seed?.share ?? (account.kind === "icloud" ? 0.4 : 1);
    for (const mailbox of accountMailboxes) {
      const count = Math.round((MESSAGES_PER_ROLE[mailbox.role] ?? 0) * accountShare);
      let minutesAgo = 4;
      let thread: FakeThread | null = null;
      for (let index = 0; index < count; index += 1) {
        rowId += 1;
        minutesAgo += 3 + Math.floor(random.next() * 180);
        const topic = random.pick(TOPICS);
        const continuesThread: boolean = thread !== null && random.chance(0.35);
        const isSent = mailbox.role === "sent";
        const correspondent = random.pick(SENDERS);
        const from = isSent ? ownAddress(account) : correspondent;
        const to = isSent ? [correspondent] : [ownAddress(account)];
        const previous: FakeThread | null = continuesThread ? thread : null;
        const threadSubject: string = previous === null ? topic.subject : previous.subject;
        const subject = previous === null ? threadSubject : `Re: ${threadSubject}`;
        const conversationKey: string =
          previous === null ? `conv-${account.id}-${rowId}` : previous.key;
        const inReplyTo = previous === null ? null : previous.lastKey;
        const placement = placementIn({ accounts, mailboxes }, mailbox);
        const extraLabel =
          account.kind === "gmail" && mailbox.role === "inbox" && random.chance(0.1)
            ? [random.pick(otherMailboxes).id]
            : [];
        const storage =
          mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? mailbox;
        const isInbox = mailbox.role === "inbox";
        const message = buildMessage(random, {
          rowId,
          account,
          mailbox: storage,
          labels: [...placement.labels, ...extraLabel],
          from,
          to,
          subject,
          body: topic.body,
          receivedAtMillis: nowMillis - GENERATED_AFTER_MILLIS - minutesAgo * 60_000,
          conversationKey,
          inReplyTo,
          isRead: isSent || index > 6 ? random.chance(0.9) : random.chance(0.3),
          isFlagged: random.chance(0.004),
          attachmentCount: random.chance(0.15) ? 1 + Math.floor(random.next() * 2) : 0,
          attachmentsDownloaded: random.chance(0.85),
          bodyDownloaded: !(isInbox && index === 3),
          extraHtml: extraHtmlFor(isInbox, index),
        });
        messages.set(message.summary.id, message);
        thread = {
          key: conversationKey,
          subject: threadSubject,
          lastKey: message.summary.key,
        };
      }
    }
  }

  rowId = addBulkSender({ accounts, mailboxes }, messages, random, rowId, nowMillis);
  rowId = addFeatured({ accounts, mailboxes }, messages, random, rowId, nowMillis);
  rowId = addOddMessages({ accounts, mailboxes }, messages, random, rowId, nowMillis);
  rowId = addDeadlineMail({ accounts, mailboxes }, messages, random, rowId, nowMillis);
  return { accounts, mailboxes, messages, nextRowId: rowId + 1, randomState: random.state };
}

function newestIn(state: FakeMailState, conversationId: string): FakeMessage | undefined {
  let newest: FakeMessage | undefined;
  for (const message of state.messages.values()) {
    if (message.summary.conversationId !== conversationId) continue;
    if (newest === undefined || message.summary.receivedAt > newest.summary.receivedAt) {
      newest = message;
    }
  }
  return newest;
}

/** A reply arriving in an existing conversation, in the mailbox its newest message is in. */
function makeReplyArrival(
  state: FakeMailState,
  nowMillis: number,
  newest: FakeMessage,
): readonly [FakeMessage, FakeMailState] {
  const random = new Random(state.randomState);
  const account =
    state.accounts.find((candidate) => candidate.id === newest.summary.accountId) ??
    state.accounts[0];
  const storage =
    state.mailboxes.find((candidate) => candidate.id === newest.summary.mailboxId) ??
    state.mailboxes[0];
  const rowId = state.nextRowId;
  const subject = newest.summary.subject.startsWith("Re: ")
    ? newest.summary.subject
    : `Re: ${newest.summary.subject}`;
  const message = buildMessage(random, {
    rowId,
    account: account as Account,
    mailbox: storage as FakeMailbox,
    labels: newest.summary.labels,
    from: newest.summary.from,
    to: [ownAddress(account as Account)],
    subject,
    body: "One more thing on this, when you have a moment.",
    receivedAtMillis: nowMillis,
    conversationKey: newest.summary.conversationId,
    inReplyTo: newest.summary.key,
    isRead: false,
    isFlagged: false,
    attachmentCount: 0,
    attachmentsDownloaded: true,
  });
  const messages = new Map(state.messages);
  messages.set(message.summary.id, message);
  return [message, { ...state, messages, nextRowId: rowId + 1, randomState: random.state }];
}

/**
 * A new message arriving in one of the inboxes, as Mail's sync would deliver it. With a
 * conversation named, it arrives as a reply in that conversation instead.
 */
export function makeArrival(
  state: FakeMailState,
  nowMillis: number,
  replyToConversation: string | null = null,
): readonly [FakeMessage, FakeMailState] {
  const newest = replyToConversation === null ? undefined : newestIn(state, replyToConversation);
  if (newest !== undefined) return makeReplyArrival(state, nowMillis, newest);
  const random = new Random(state.randomState);
  const inboxes = state.mailboxes.filter((mailbox) => mailbox.role === "inbox");
  const mailbox = random.pick(inboxes);
  const account =
    state.accounts.find((candidate) => candidate.id === mailbox.accountId) ?? state.accounts[0];
  const topic = random.pick(TOPICS);
  const rowId = state.nextRowId;
  const placement = placementIn(state, mailbox);
  const storage =
    state.mailboxes.find((candidate) => candidate.id === placement.mailboxId) ?? mailbox;
  const message = buildMessage(random, {
    rowId,
    account: account as Account,
    mailbox: storage,
    labels: placement.labels,
    from: random.pick(SENDERS),
    to: [ownAddress(account as Account)],
    subject: topic.subject,
    body: topic.body,
    receivedAtMillis: nowMillis,
    conversationKey: `conv-${mailbox.accountId}-${rowId}`,
    inReplyTo: null,
    isRead: false,
    isFlagged: false,
    attachmentCount: 0,
    attachmentsDownloaded: true,
  });
  const messages = new Map(state.messages);
  messages.set(message.summary.id, message);
  return [message, { ...state, messages, nextRowId: rowId + 1, randomState: random.state }];
}

export function makeRowId(rowId: number): MessageId {
  return MessageId.make(String(rowId));
}

/**
 * Finds a message by id, or by key when the id went stale after a move: the copy in the ref's
 * mailbox, or the only copy in that mailbox's account.
 */
export function findMessage(state: FakeMailState, ref: MessageRef): FakeMessage | undefined {
  const byId = state.messages.get(ref.id);
  if (byId !== undefined && byId.summary.key === ref.key) return byId;
  const accountId = state.mailboxes.find((mailbox) => mailbox.id === ref.mailboxId)?.accountId;
  const sameAccount: Array<FakeMessage> = [];
  for (const message of state.messages.values()) {
    if (message.summary.key !== ref.key) continue;
    if (message.summary.mailboxId === ref.mailboxId) return message;
    if (message.summary.accountId === accountId) sameAccount.push(message);
  }
  if (sameAccount.length !== 1) return undefined;
  return sameAccount[0];
}
