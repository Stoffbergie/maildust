import {
  AccountId,
  MailboxId,
  type Account,
  type AccountKind,
  type Mailbox,
  type MailboxRole,
} from "@mailbridge/contracts";

import type { AppleAccount } from "./appleAccounts.ts";
import type { SentIdentity } from "./sentIdentities.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { numberColumn, textColumn } from "./messageRows.ts";
import { storedNameRepairs } from "./storedNames.ts";

export interface MailboxRow {
  readonly rowId: number;
  readonly url: string;
  readonly totalCount: number;
  readonly unreadCount: number;
  readonly deletedCount: number;
  readonly sourceRowId: number | null;
}

export interface CatalogMailbox {
  readonly rowId: number;
  readonly id: MailboxId;
  readonly accountId: AccountId;
  readonly scheme: string;
  readonly path: ReadonlyArray<string>;
  readonly role: MailboxRole;
  readonly visible: boolean;
  /** Set on a Gmail label: the mailbox that stores its messages, `[Gmail]/All Mail`. */
  readonly sourceRowId: number | null;
  readonly totalCount: number;
  readonly unreadCount: number;
}

export interface MailboxCatalog {
  readonly mailboxes: ReadonlyArray<CatalogMailbox>;
  readonly byRowId: ReadonlyMap<number, CatalogMailbox>;
  /** Accounts in the order their first mailbox appears. */
  readonly accounts: ReadonlyArray<{ readonly id: AccountId; readonly scheme: string }>;
  /** Display names Mail stored half decoded, by the stored text, as their messages give them. */
  readonly nameRepairs: ReadonlyMap<string, string>;
}

const GMAIL_ROOTS = new Set(["[gmail]", "[google mail]"]);
const LOCAL_INTERNAL_MAILBOXES = /^(outbox|sendlater|import(-\d+)?)$/i;

const ROLE_BY_GMAIL_NAME: Readonly<Record<string, MailboxRole>> = {
  "all mail": "archive",
  "sent mail": "sent",
  drafts: "drafts",
  trash: "trash",
  bin: "trash",
  spam: "junk",
};

const ROLE_BY_TOP_LEVEL_NAME: Readonly<Record<string, MailboxRole>> = {
  inbox: "inbox",
  sent: "sent",
  "sent messages": "sent",
  "sent items": "sent",
  "sent mail": "sent",
  drafts: "drafts",
  trash: "trash",
  bin: "trash",
  "deleted messages": "trash",
  "deleted items": "trash",
  junk: "junk",
  "junk email": "junk",
  "junk e-mail": "junk",
  spam: "junk",
  archive: "archive",
};

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Splits `imap://<account-uuid>/%5BGmail%5D/All%20Mail` into scheme, account and path. */
export function parseMailboxUrl(url: string) {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i.exec(url);
  if (match === null) return null;
  const path = (match[3] ?? "").split("/").filter((segment) => segment !== "");
  return {
    scheme: (match[1] ?? "").toLowerCase(),
    accountId: match[2] ?? "",
    path: path.map(decodeSegment),
  };
}

/**
 * A mailbox's role from its path. In a Gmail account only `INBOX` and the folders under the
 * `[Gmail]` root have roles; a label the user named "Archive" or "Sent" is just a label.
 */
function roleFor(path: ReadonlyArray<string>, isGmail: boolean): MailboxRole {
  const lowered = path.map((segment) => segment.toLowerCase());
  const [first, second] = lowered;
  if (
    lowered.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    GMAIL_ROOTS.has(first)
  ) {
    return ROLE_BY_GMAIL_NAME[second] ?? "other";
  }
  if (lowered.length !== 1 || first === undefined) return "other";
  if (isGmail) return first === "inbox" ? "inbox" : "other";
  return ROLE_BY_TOP_LEVEL_NAME[first] ?? "other";
}

/**
 * The names Mail and mail services give an account's trash, most usual first. Mail records no
 * trash mailbox of its own for an account, so an account whose folders match several names has
 * its trash in the first and the others are ordinary folders. Exchange calls it Deleted Items.
 */
const TRASH_NAMES = ["trash", "deleted messages", "deleted items", "bin"];
const EXCHANGE_TRASH_NAMES = ["deleted items", ...TRASH_NAMES];

function trashRank(mailbox: CatalogMailbox): number {
  if (mailbox.path.length === 2) return -1;
  const names = mailbox.scheme === "ews" ? EXCHANGE_TRASH_NAMES : TRASH_NAMES;
  const rank = names.indexOf((mailbox.path[0] ?? "").toLowerCase());
  return rank === -1 ? names.length : rank;
}

/** One trash for each account: its best-named trash mailbox keeps the role, others lose it. */
function oneTrashEach(mailboxes: ReadonlyArray<CatalogMailbox>): ReadonlyArray<CatalogMailbox> {
  const trashByAccount = new Map<string, CatalogMailbox>();
  for (const mailbox of mailboxes) {
    if (mailbox.role !== "trash") continue;
    const current = trashByAccount.get(mailbox.accountId);
    if (current === undefined || trashRank(mailbox) < trashRank(current)) {
      trashByAccount.set(mailbox.accountId, mailbox);
    }
  }
  return mailboxes.map((mailbox) => {
    if (mailbox.role !== "trash" || trashByAccount.get(mailbox.accountId) === mailbox) {
      return mailbox;
    }
    return { ...mailbox, role: "other" };
  });
}

const IMPORT_FOLDER = /^import(-\d+)?$/i;

export function isImportedMailbox(mailbox: CatalogMailbox, mailboxName: string): boolean {
  return (
    mailbox.scheme === "local" &&
    mailbox.path.length === 2 &&
    mailbox.path[1] === mailboxName &&
    IMPORT_FOLDER.test(mailbox.path[0] ?? "")
  );
}

function isVisible(scheme: string, path: ReadonlyArray<string>): boolean {
  if (path.length === 0) return false;
  if (scheme !== "local") return true;
  return !LOCAL_INTERNAL_MAILBOXES.test(path[0] ?? "");
}

export function buildCatalog(rows: ReadonlyArray<MailboxRow>): MailboxCatalog {
  const mailboxes: Array<CatalogMailbox> = [];
  const accounts: Array<{ id: AccountId; scheme: string }> = [];
  const seenAccounts = new Set<string>();
  const parsedRows = rows.map((row) => ({ row, parsed: parseMailboxUrl(row.url) }));
  const gmailAccounts = new Set<string>();
  for (const { parsed } of parsedRows) {
    if (parsed !== null && GMAIL_ROOTS.has((parsed.path[0] ?? "").toLowerCase())) {
      gmailAccounts.add(parsed.accountId);
    }
  }
  for (const { row, parsed } of parsedRows) {
    if (parsed === null || parsed.accountId === "") continue;
    const visible = isVisible(parsed.scheme, parsed.path);
    const accountId = AccountId.make(parsed.accountId);
    if (visible && !seenAccounts.has(parsed.accountId)) {
      seenAccounts.add(parsed.accountId);
      accounts.push({ id: accountId, scheme: parsed.scheme });
    }
    mailboxes.push({
      rowId: row.rowId,
      id: MailboxId.make(String(row.rowId)),
      accountId,
      scheme: parsed.scheme,
      path: parsed.path,
      role: roleFor(parsed.path, gmailAccounts.has(parsed.accountId)),
      visible,
      sourceRowId: row.sourceRowId,
      totalCount: Math.max(0, row.totalCount - row.deletedCount),
      unreadCount: Math.max(0, row.unreadCount),
    });
  }
  const withOneTrash = oneTrashEach(mailboxes);
  return {
    mailboxes: withOneTrash,
    byRowId: new Map(withOneTrash.map((mailbox) => [mailbox.rowId, mailbox])),
    accounts,
    nameRepairs: new Map(),
  };
}

export function toMailbox(mailbox: CatalogMailbox): Mailbox {
  return {
    id: mailbox.id,
    accountId: mailbox.accountId,
    path: mailbox.path,
    displayName: mailbox.path.at(-1) ?? "",
    role: mailbox.role,
    unreadCount: mailbox.unreadCount,
    totalCount: mailbox.totalCount,
  };
}

function hasGmailRoot(catalog: MailboxCatalog, accountId: AccountId): boolean {
  return catalog.mailboxes.some(
    (mailbox) =>
      mailbox.accountId === accountId && GMAIL_ROOTS.has((mailbox.path[0] ?? "").toLowerCase()),
  );
}

function fallbackKind(catalog: MailboxCatalog, accountId: AccountId, scheme: string): AccountKind {
  if (scheme === "local") return "local";
  if (scheme === "ews") return "exchange";
  if (hasGmailRoot(catalog, accountId)) return "gmail";
  if (scheme === "imap") return "imap";
  return "other";
}

/**
 * An account that keeps a `[Gmail]` folder behaves like Gmail, whatever macOS calls it: an IMAP
 * account set up by hand for a Gmail address still archives the Gmail way.
 */
function kindOf(
  catalog: MailboxCatalog,
  entry: { readonly id: AccountId; readonly scheme: string },
  known: AppleAccount | undefined,
): AccountKind {
  if (entry.scheme === "local") return "local";
  if (hasGmailRoot(catalog, entry.id)) return "gmail";
  return known?.kind ?? fallbackKind(catalog, entry.id, entry.scheme);
}

const FALLBACK_NAMES: Readonly<Record<AccountKind, string>> = {
  gmail: "Google",
  icloud: "iCloud",
  exchange: "Exchange",
  imap: "IMAP",
  local: "On My Mac",
  other: "Mail",
};

export function toAccounts(
  catalog: MailboxCatalog,
  appleAccounts: ReadonlyMap<string, AppleAccount>,
  sentIdentities: ReadonlyMap<AccountId, SentIdentity>,
): ReadonlyArray<Account> {
  return catalog.accounts.map((entry) => {
    const known = appleAccounts.get(entry.id);
    const sent = sentIdentities.get(entry.id);
    const kind = kindOf(catalog, entry, known);
    const knownIdentities = known?.identities ?? [];
    const sentName = sent?.fullName ?? null;
    const identities =
      knownIdentities.length > 0 || kind === "local"
        ? knownIdentities.map((identity) => ({ ...identity, name: identity.name ?? sentName }))
        : (sent?.identities ?? []);
    return {
      id: entry.id,
      name: known?.name ?? FALLBACK_NAMES[kind],
      kind,
      identities,
    };
  });
}

const MAILBOX_ROWS_SQL =
  "SELECT ROWID AS rowId, url, total_count AS totalCount, unread_count AS unreadCount, deleted_count AS deletedCount, source AS sourceRowId FROM mailboxes ORDER BY ROWID";

const catalogs = new WeakMap<
  OpenMailStore,
  { readonly version: number; readonly catalog: MailboxCatalog }
>();

/** The mailbox catalog, rebuilt only after Mail commits a change to its index. */
export function readCatalog(store: OpenMailStore): MailboxCatalog {
  const versionRow = store.statement("PRAGMA data_version").get();
  const version = versionRow === undefined ? 0 : numberColumn(versionRow, "data_version");
  const cached = catalogs.get(store);
  if (cached !== undefined && cached.version === version) return cached.catalog;
  const rows: Array<MailboxRow> = store
    .statement(MAILBOX_ROWS_SQL)
    .all()
    .map((row) => ({
      rowId: numberColumn(row, "rowId"),
      url: textColumn(row, "url") ?? "",
      totalCount: numberColumn(row, "totalCount"),
      unreadCount: numberColumn(row, "unreadCount"),
      deletedCount: numberColumn(row, "deletedCount"),
      sourceRowId: row.sourceRowId === null ? null : numberColumn(row, "sourceRowId"),
    }));
  const mailboxes = buildCatalog(rows);
  const catalog = { ...mailboxes, nameRepairs: storedNameRepairs(store, mailboxes.byRowId) };
  catalogs.set(store, { version, catalog });
  return catalog;
}
