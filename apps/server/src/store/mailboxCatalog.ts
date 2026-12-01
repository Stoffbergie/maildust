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
import { NO_HINTS, type RoleHints, readRoleHints } from "./mailboxRoleHints.ts";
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
  /** Display names Mail stored half decoded, as their messages give them, by `repairKey`. */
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

/**
 * Top-level names that give a mailbox its role when Mail records nothing better: English as
 * iCloud, IMAP hosts and Exchange name them, and the common German, French, Spanish, Portuguese,
 * Italian and Dutch names.
 */
const NAMES_BY_ROLE: Readonly<Record<Exclude<MailboxRole, "other">, ReadonlyArray<string>>> = {
  inbox: ["inbox"],
  archive: [
    "archive",
    "archives",
    "archiv",
    "archivo",
    "archivos",
    "arquivo",
    "archivio",
    "archief",
  ],
  trash: [
    "trash",
    "bin",
    "deleted messages",
    "deleted items",
    "papierkorb",
    "gelöschte elemente",
    "gelöschte objekte",
    "corbeille",
    "éléments supprimés",
    "papelera",
    "elementos eliminados",
    "lixeira",
    "lixo",
    "itens excluídos",
    "cestino",
    "posta eliminata",
    "elementi eliminati",
    "prullenbak",
    "verwijderde items",
  ],
  junk: [
    "junk",
    "junk email",
    "junk e-mail",
    "junk-e-mail",
    "spam",
    "courrier indésirable",
    "courriers indésirables",
    "correo no deseado",
    "lixo eletrônico",
    "posta indesiderata",
    "ongewenste e-mail",
  ],
  sent: [
    "sent",
    "sent messages",
    "sent items",
    "sent mail",
    "gesendet",
    "gesendete elemente",
    "gesendete objekte",
    "envoyés",
    "éléments envoyés",
    "enviados",
    "elementos enviados",
    "itens enviados",
    "inviati",
    "posta inviata",
    "elementi inviati",
    "verzonden",
    "verzonden items",
  ],
  drafts: ["drafts", "entwürfe", "brouillons", "borradores", "rascunhos", "bozze", "concepten"],
};

const ROLE_BY_TOP_LEVEL_NAME: ReadonlyMap<string, MailboxRole> = new Map(
  Object.entries(NAMES_BY_ROLE).flatMap(([role, names]) =>
    names.map((name) => [name, role as MailboxRole] as const),
  ),
);

/** Special-use tokens Mail writes at the end of a Mailbox Behaviours path, by the role they mean. */
const ROLE_BY_TOKEN: ReadonlyMap<string, MailboxRole> = new Map([
  ["\\allmail", "archive"],
  ["\\all", "archive"],
  ["\\archive", "archive"],
  ["\\trash", "trash"],
  ["\\drafts", "drafts"],
  ["\\junk", "junk"],
  ["\\spam", "junk"],
  ["\\sent", "sent"],
]);

function normalisedName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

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
 * A mailbox's role from its name. In a Gmail account only `INBOX` and the folders under the
 * `[Gmail]` root have roles; a label the user named "Archive" or "Sent" is just a label.
 */
function roleByName(path: ReadonlyArray<string>, isGmail: boolean): MailboxRole {
  const lowered = path.map(normalisedName);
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
  return ROLE_BY_TOP_LEVEL_NAME.get(first) ?? "other";
}

/** The role the account's Mailbox Behaviours give this path, by exact path or by token. */
function roleByBehaviour(path: ReadonlyArray<string>, hints: RoleHints): MailboxRole | null {
  const joined = normalisedName(path.join("/"));
  for (const [role, value] of hints.behaviours) {
    const segments = value.split("/");
    const last = segments.at(-1) ?? "";
    if (!last.startsWith("\\")) {
      if (normalisedName(value) === joined) return role;
      continue;
    }
    const tokenRole = ROLE_BY_TOKEN.get(last.toLowerCase());
    const parent = normalisedName(segments.slice(0, -1).join("/"));
    const pathParent = normalisedName(path.slice(0, -1).join("/"));
    if (tokenRole === role && parent === pathParent) {
      if (hints.specialUse.get(path.join("/")) === tokenRole) return role;
    }
  }
  return null;
}

interface RankedRole {
  readonly role: MailboxRole;
  /** 0 from Mail's Mailbox Behaviours, 1 from a special-use flag, 2 from the name. */
  readonly rank: number;
}

function rankedRole(path: ReadonlyArray<string>, isGmail: boolean, hints: RoleHints): RankedRole {
  const byBehaviour = roleByBehaviour(path, hints);
  if (byBehaviour !== null) return { role: byBehaviour, rank: 0 };
  const bySpecialUse = hints.specialUse.get(path.join("/"));
  if (bySpecialUse !== undefined) return { role: bySpecialUse, rank: 1 };
  return { role: roleByName(path, isGmail), rank: 2 };
}

/**
 * Each mailbox's role within its account: from Mail's Mailbox Behaviours first, then the IMAP
 * special-use flags Mail recorded, then the name. When better evidence names a mailbox for a
 * role, other mailboxes that only have the role's name are ordinary folders.
 */
export function assignRoles(
  mailboxes: ReadonlyArray<{ readonly accountId: string; readonly path: ReadonlyArray<string> }>,
  options: {
    readonly isGmail: (accountId: string) => boolean;
    readonly hints: (accountId: string) => RoleHints;
  },
): ReadonlyArray<MailboxRole> {
  const ranked = mailboxes.map((mailbox) =>
    rankedRole(mailbox.path, options.isGmail(mailbox.accountId), options.hints(mailbox.accountId)),
  );
  const bestRank = new Map<string, number>();
  ranked.forEach((entry, index) => {
    if (entry.role === "other") return;
    const key = `${mailboxes[index]?.accountId}\u0000${entry.role}`;
    bestRank.set(key, Math.min(bestRank.get(key) ?? entry.rank, entry.rank));
  });
  return ranked.map((entry, index) => {
    if (entry.role === "other" || entry.role === "inbox") return entry.role;
    const key = `${mailboxes[index]?.accountId}\u0000${entry.role}`;
    return bestRank.get(key) === entry.rank ? entry.role : "other";
  });
}

/**
 * One trash for each account: the first trash-named mailbox in Mail's order, which is where
 * Delete moves mail. Any other mailbox with a trash name is an ordinary folder.
 */
function oneTrashEach(mailboxes: ReadonlyArray<CatalogMailbox>): ReadonlyArray<CatalogMailbox> {
  const trashByAccount = new Map<string, CatalogMailbox>();
  for (const mailbox of mailboxes) {
    if (mailbox.role === "trash" && !trashByAccount.has(mailbox.accountId)) {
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

export function buildCatalog(
  rows: ReadonlyArray<MailboxRow>,
  hints: ReadonlyMap<string, RoleHints> = new Map(),
): MailboxCatalog {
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
  const placed = parsedRows.flatMap(({ row, parsed }) =>
    parsed === null || parsed.accountId === "" ? [] : [{ row, parsed }],
  );
  const roles = assignRoles(
    placed.map(({ parsed }) => ({ accountId: parsed.accountId, path: parsed.path })),
    {
      isGmail: (accountId) => gmailAccounts.has(accountId),
      hints: (accountId) => hints.get(accountId) ?? NO_HINTS,
    },
  );
  for (const [index, { row, parsed }] of placed.entries()) {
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
      role: roles[index] ?? "other",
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
  const accountIds = [
    ...new Set(
      rows.flatMap((row) => {
        const parsed = parseMailboxUrl(row.url);
        return parsed === null || parsed.scheme === "local" ? [] : [parsed.accountId];
      }),
    ),
  ];
  const mailboxes = buildCatalog(rows, readRoleHints(store.location.versionRoot, accountIds));
  const catalog = { ...mailboxes, nameRepairs: storedNameRepairs(store) };
  catalogs.set(store, { version, catalog });
  return catalog;
}
