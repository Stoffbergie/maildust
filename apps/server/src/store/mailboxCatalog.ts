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

/**
 * The names the app recognised before it read Mail's own records or other languages. A mailbox
 * these name keeps its role, so a setup that worked keeps settling and deleting where it did.
 */
const LONG_KNOWN_NAMES: ReadonlySet<string> = new Set([
  "inbox",
  "sent",
  "sent messages",
  "sent items",
  "sent mail",
  "drafts",
  "trash",
  "bin",
  "deleted messages",
  "deleted items",
  "junk",
  "junk email",
  "junk e-mail",
  "spam",
  "archive",
]);

/** The archive names in the case a person writes them, for looking an archive up in Mail. */
export const ARCHIVE_NAMES: ReadonlyArray<string> = NAMES_BY_ROLE.archive.map(
  (name) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`,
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

interface NamedRole {
  readonly role: MailboxRole;
  /** True for a name the app recognised before it read Mail's records or other languages. */
  readonly longKnown: boolean;
}

/**
 * A mailbox's role from its name. In a Gmail account only `INBOX` and the folders under the
 * `[Gmail]` root have roles; a label the user named "Archive" or "Sent" is just a label.
 */
function roleByName(path: ReadonlyArray<string>, isGmail: boolean): NamedRole {
  const lowered = path.map(normalisedName);
  const [first, second] = lowered;
  if (
    lowered.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    GMAIL_ROOTS.has(first)
  ) {
    return { role: ROLE_BY_GMAIL_NAME[second] ?? "other", longKnown: true };
  }
  if (lowered.length !== 1 || first === undefined) return { role: "other", longKnown: true };
  if (isGmail) return { role: first === "inbox" ? "inbox" : "other", longKnown: true };
  return {
    role: ROLE_BY_TOP_LEVEL_NAME.get(first) ?? "other",
    longKnown: LONG_KNOWN_NAMES.has(first),
  };
}

type AccountMailbox = { readonly index: number; readonly path: ReadonlyArray<string> };

/**
 * The mailbox a Mailbox Behaviours setting names: the exact path, else the one mailbox whose
 * path matches ignoring case, or for a token such as `[Gmail]/\AllMail` the mailbox under that
 * parent carrying the matching special-use flag.
 */
function mailboxForBehaviour(
  value: string,
  mailboxes: ReadonlyArray<AccountMailbox>,
  hints: RoleHints,
): number | null {
  const segments = value.split("/");
  const last = segments.at(-1) ?? "";
  if (last.startsWith("\\")) {
    const tokenRole = ROLE_BY_TOKEN.get(last.toLowerCase());
    const parent = segments.slice(0, -1).join("/");
    const flagged = mailboxes.filter(
      (mailbox) =>
        mailbox.path.slice(0, -1).join("/") === parent &&
        tokenRole !== undefined &&
        hints.specialUse.get(mailbox.path.join("/")) === tokenRole,
    );
    return flagged.length === 1 ? (flagged[0]?.index ?? null) : null;
  }
  const exact = mailboxes.find((mailbox) => mailbox.path.join("/") === value);
  if (exact !== undefined) return exact.index;
  const folded = mailboxes.filter(
    (mailbox) => normalisedName(mailbox.path.join("/")) === normalisedName(value),
  );
  return folded.length === 1 ? (folded[0]?.index ?? null) : null;
}

/** How sure a role is: lower wins. */
const RANK = { longKnownName: 0, behaviour: 1, specialUse: 2, addedName: 3 } as const;

interface Candidate {
  readonly index: number;
  readonly role: MailboxRole;
  readonly rank: number;
}

/**
 * Each mailbox's role within its account, one mailbox per role. The names the app always knew
 * come first, so what settled or deleted into a mailbox before keeps doing so; Mail's Mailbox
 * Behaviours, then the IMAP special-use flags Mail recorded, then names in other languages only
 * fill a role no such name gave. A Gmail account always archives into All Mail. Between equals,
 * Mail's own order decides.
 */
export function assignRoles(
  mailboxes: ReadonlyArray<{ readonly accountId: string; readonly path: ReadonlyArray<string> }>,
  options: {
    readonly isGmail: (accountId: string) => boolean;
    readonly hints: (accountId: string) => RoleHints;
  },
): ReadonlyArray<MailboxRole> {
  const byAccount = new Map<string, Array<AccountMailbox>>();
  mailboxes.forEach((mailbox, index) => {
    const list = byAccount.get(mailbox.accountId) ?? [];
    list.push({ index, path: mailbox.path });
    byAccount.set(mailbox.accountId, list);
  });
  const roles: Array<MailboxRole> = mailboxes.map(() => "other");
  for (const [accountId, accountMailboxes] of byAccount) {
    const isGmail = options.isGmail(accountId);
    const hints = options.hints(accountId);
    const candidates: Array<Candidate> = [];
    for (const mailbox of accountMailboxes) {
      const named = roleByName(mailbox.path, isGmail);
      if (named.role !== "other") {
        const rank = named.longKnown ? RANK.longKnownName : RANK.addedName;
        candidates.push({ index: mailbox.index, role: named.role, rank });
      }
      const flagged = hints.specialUse.get(mailbox.path.join("/"));
      if (flagged !== undefined) {
        candidates.push({ index: mailbox.index, role: flagged, rank: RANK.specialUse });
      }
    }
    for (const [role, value] of hints.behaviours) {
      if (isGmail && role === "archive") continue;
      const index = mailboxForBehaviour(value, accountMailboxes, hints);
      if (index !== null) candidates.push({ index, role, rank: RANK.behaviour });
    }
    const bestForMailbox = new Map<number, Candidate>();
    for (const candidate of candidates) {
      const known = bestForMailbox.get(candidate.index);
      if (known === undefined || candidate.rank < known.rank) {
        bestForMailbox.set(candidate.index, candidate);
      }
    }
    const winnerForRole = new Map<MailboxRole, Candidate>();
    for (const candidate of bestForMailbox.values()) {
      const known = winnerForRole.get(candidate.role);
      const better =
        known === undefined ||
        candidate.rank < known.rank ||
        (candidate.rank === known.rank && candidate.index < known.index);
      if (better) winnerForRole.set(candidate.role, candidate);
    }
    for (const [role, winner] of winnerForRole) roles[winner.index] = role;
  }
  return roles;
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
