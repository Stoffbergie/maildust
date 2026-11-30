import {
  AccountId,
  MailboxId,
  type Account,
  type AccountKind,
  type Mailbox,
  type MailboxRole,
} from "@mailbridge/contracts";

import type { AppleAccount } from "./appleAccounts.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { numberColumn, textColumn } from "./messageRows.ts";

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

function roleFor(path: ReadonlyArray<string>): MailboxRole {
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
  if (lowered.length === 1 && first !== undefined) return ROLE_BY_TOP_LEVEL_NAME[first] ?? "other";
  return "other";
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
  for (const row of rows) {
    const parsed = parseMailboxUrl(row.url);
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
      role: roleFor(parsed.path),
      visible,
      sourceRowId: row.sourceRowId,
      totalCount: Math.max(0, row.totalCount - row.deletedCount),
      unreadCount: Math.max(0, row.unreadCount),
    });
  }
  return {
    mailboxes,
    byRowId: new Map(mailboxes.map((mailbox) => [mailbox.rowId, mailbox])),
    accounts,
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

function fallbackKind(catalog: MailboxCatalog, accountId: AccountId, scheme: string): AccountKind {
  if (scheme === "local") return "local";
  if (scheme === "ews") return "exchange";
  const hasGmailRoot = catalog.mailboxes.some(
    (mailbox) =>
      mailbox.accountId === accountId && GMAIL_ROOTS.has((mailbox.path[0] ?? "").toLowerCase()),
  );
  if (hasGmailRoot) return "gmail";
  if (scheme === "imap") return "imap";
  return "other";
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
): ReadonlyArray<Account> {
  return catalog.accounts.map((entry) => {
    const known = appleAccounts.get(entry.id);
    const kind =
      entry.scheme === "local"
        ? "local"
        : (known?.kind ?? fallbackKind(catalog, entry.id, entry.scheme));
    return {
      id: entry.id,
      name: known?.name ?? FALLBACK_NAMES[kind],
      kind,
      addresses: known?.addresses ?? [],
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
  const catalog = buildCatalog(rows);
  catalogs.set(store, { version, catalog });
  return catalog;
}
