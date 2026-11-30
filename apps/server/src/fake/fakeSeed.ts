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
} from "@mailbridge/contracts";
import * as DateTime from "effect/DateTime";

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
}

const ACCOUNT_SEEDS: ReadonlyArray<AccountSeed> = [
  {
    account: {
      id: AccountId.make("acct-personal"),
      name: "Personal",
      kind: "gmail",
      addresses: ["alex.rivera@example.com"],
      fullName: "Alex Rivera",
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
      addresses: ["a.rivera@example.net"],
      fullName: "Alex Rivera",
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
      addresses: ["alex@example.org"],
      fullName: null,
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

function mailboxIdFor(accountId: AccountId, path: ReadonlyArray<string>): MailboxId {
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
  const label = new TextEncoder().encode(`Mailbridge fake attachment ${fileName}\n`);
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
  const text = `Hi ${greeting},\n\n${draft.body}\n\nThanks,\n${signature}`;
  const html = `<p>Hi ${escapeHtml(greeting)},</p><p>${escapeHtml(draft.body)}</p><p>Thanks,<br>${escapeHtml(signature)}</p>${draft.extraHtml ?? ""}`;
  return {
    bodyDownloaded: draft.bodyDownloaded ?? true,
    summary: {
      id: MessageId.make(String(draft.rowId)),
      key,
      conversationId: ConversationId.make(draft.conversationKey),
      accountId: draft.account.id,
      mailboxId: draft.mailbox.id,
      subject: draft.subject,
      from: draft.from,
      receivedAt: isoAt(draft.receivedAtMillis),
      snippet: draft.body.slice(0, 140),
      isRead: draft.isRead,
      isFlagged: draft.isFlagged,
      hasAttachments: attachments.length > 0,
      labels: draft.labels,
    },
    sentAt: isoAt(draft.receivedAtMillis - 30_000),
    to: draft.to,
    cc: [],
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
  return { name: "Alex Rivera", address: account.addresses[0] ?? "alex@example.com" };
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
    const accountShare = account.kind === "icloud" ? 0.4 : 1;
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
          receivedAtMillis: nowMillis - minutesAgo * 60_000,
          conversationKey,
          inReplyTo,
          isRead: isSent || index > 6 ? random.chance(0.9) : random.chance(0.3),
          isFlagged: random.chance(0.06),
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

  return { accounts, mailboxes, messages, nextRowId: rowId + 1, randomState: random.state };
}

/** A new message arriving in one of the inboxes, as Mail's sync would deliver it. */
export function makeArrival(
  state: FakeMailState,
  nowMillis: number,
): readonly [FakeMessage, FakeMailState] {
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
