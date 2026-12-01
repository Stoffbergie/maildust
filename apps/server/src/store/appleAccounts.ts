// @effect-diagnostics nodeBuiltinImport:off -- macOS keeps its accounts in SQLite and node:sqlite reads it without a native build.
import { DatabaseSync } from "node:sqlite";

import type { AccountKind, SendingIdentity } from "@mailbridge/contracts";
import { parseBuffer } from "bplist-parser";

export interface AppleAccount {
  readonly name: string | null;
  readonly kind: AccountKind | null;
  /** The addresses Mail sends from, its default first, each with its sender name. */
  readonly identities: ReadonlyArray<SendingIdentity>;
}

/**
 * Mail's own list of sending identities for an account: what its From menu offers. Each entry
 * has a display name and the addresses it sends from, with flags for enabled and default.
 */
const EMAIL_ALIASES_KEY = "EmailAliases";

/**
 * Where an account without `EmailAliases` keeps its one mail address. An Apple Account keeps its
 * iCloud Mail addresses in `appleIDAliases`; its `appleId` and `primaryEmail` are the login, which
 * can be any address and is never one iCloud Mail sends from.
 */
const SINGLE_ADDRESS_KEYS = ["IdentityEmailAddress", "DAAccountEmailAddress"];
const ICLOUD_ADDRESS_KEY = "appleIDAliases";

/** Mail's Full Name setting first, then the name macOS keeps for the account's owner. */
const FULL_NAME_PROPERTY_KEYS = ["FullUserName", "ACPropertyFullName"];

const KEYED_ARCHIVER_NULL = "$null";

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

interface AccountRow {
  readonly pk: number;
  readonly type: string | null;
  readonly description: string | null;
  readonly username: string | null;
  readonly parentPk: number | null;
  readonly parentType: string | null;
  readonly parentDescription: string | null;
  readonly parentUsername: string | null;
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePlist(value: unknown): unknown {
  if (!(value instanceof Uint8Array)) return null;
  try {
    const [root] = parseBuffer(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    return root;
  } catch {
    return null;
  }
}

function uidOf(value: unknown): number | null {
  if (!isRecord(value)) return null;
  return typeof value.UID === "number" ? value.UID : null;
}

/** Turns a keyed archive back into plain strings, booleans, arrays and objects. */
function unarchive(root: unknown): unknown {
  if (!isRecord(root) || !Array.isArray(root.$objects)) return root;
  const objects: ReadonlyArray<unknown> = root.$objects;
  const resolve = (value: unknown, depth: number): unknown => {
    if (depth > 32) return null;
    const uid = uidOf(value);
    if (uid !== null) return resolve(objects[uid], depth + 1);
    if (value === KEYED_ARCHIVER_NULL) return null;
    if (!isRecord(value)) return value;
    const keys = value["NS.keys"];
    const entries = value["NS.objects"];
    if (Array.isArray(keys) && Array.isArray(entries)) {
      const result: Record<string, unknown> = {};
      keys.forEach((key, index) => {
        const name = resolve(key, depth + 1);
        if (typeof name === "string") result[name] = resolve(entries[index], depth + 1);
      });
      return result;
    }
    if (Array.isArray(entries)) return entries.map((entry) => resolve(entry, depth + 1));
    return null;
  };
  const top = root.$top;
  return resolve(isRecord(top) ? top.root : null, 0);
}

function propertyValue(value: unknown): unknown {
  return unarchive(parsePlist(value));
}

function stringsIn(value: unknown): ReadonlyArray<string> {
  if (typeof value === "string") return [value];
  if (Array.isArray(value))
    return value.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function addressesIn(value: unknown): ReadonlyArray<string> {
  return stringsIn(value)
    .map((candidate) => candidate.trim())
    .filter((candidate) => EMAIL_PATTERN.test(candidate));
}

function nameIn(value: unknown): string | null {
  for (const candidate of stringsIn(value)) {
    const name = textOrNull(candidate);
    if (name !== null && !EMAIL_PATTERN.test(name)) return name;
  }
  return null;
}

function isEnabled(entry: Record<string, unknown>): boolean {
  return entry.IsEnabled !== false;
}

/** `EmailAliases` as identities: enabled entries only, primary entry and default address first. */
function identitiesInAliases(value: unknown, fallbackName: string | null) {
  if (!Array.isArray(value)) return [];
  const entries = value.filter(isRecord).filter(isEnabled);
  const ordered = [
    ...entries.filter((entry) => entry.IsPrimary === true),
    ...entries.filter((entry) => entry.IsPrimary !== true),
  ];
  const identities: Array<SendingIdentity> = [];
  for (const entry of ordered) {
    const name = nameIn(entry.DisplayName) ?? fallbackName;
    const addresses = Array.isArray(entry.EmailAddresses)
      ? entry.EmailAddresses.filter(isRecord).filter(isEnabled)
      : [];
    const sorted = [
      ...addresses.filter((address) => address.IsDefault === true),
      ...addresses.filter((address) => address.IsDefault !== true),
    ];
    for (const address of sorted) {
      for (const email of addressesIn(address.EmailAddress)) {
        identities.push({ name, address: email });
      }
    }
  }
  return identities;
}

function kindFor(row: AccountRow): AccountKind | null {
  switch (row.type) {
    case "com.apple.account.Exchange":
      return "exchange";
    case "com.apple.account.IMAP":
      if (row.parentType === "com.apple.account.Google") return "gmail";
      if (row.parentType === "com.apple.account.AppleAccount") return "icloud";
      return "imap";
    case "com.apple.account.Google":
      return "gmail";
    default:
      return null;
  }
}

function uniqueIdentities(identities: ReadonlyArray<SendingIdentity>) {
  const seen = new Set<string>();
  const unique: Array<SendingIdentity> = [];
  for (const identity of identities) {
    const normalized = identity.address.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(identity);
  }
  return unique;
}

/**
 * Reads names, kinds and sending identities for the given account ids from the macOS accounts
 * database. Mail's own index has none of these. The database is opened read-only.
 *
 * An account's identities are the addresses Mail would send from: its `EmailAliases`, or the one
 * identity address an account without aliases has. A login name is never one of them, so an
 * Exchange login such as a tenant address, or an Apple ID that is not an iCloud address, is left
 * out even though macOS keeps it on the account.
 */
export function readAppleAccounts(
  databasePath: string,
  identifiers: ReadonlyArray<string>,
): ReadonlyMap<string, AppleAccount> {
  const accounts = new Map<string, AppleAccount>();
  if (identifiers.length === 0) return accounts;
  const database = new DatabaseSync(databasePath, { readOnly: true, timeout: 1_000 });
  try {
    const accountQuery = database.prepare(`
      SELECT account.Z_PK AS pk, type.ZIDENTIFIER AS type,
        account.ZACCOUNTDESCRIPTION AS description, account.ZUSERNAME AS username,
        parent.Z_PK AS parentPk, parentType.ZIDENTIFIER AS parentType,
        parent.ZACCOUNTDESCRIPTION AS parentDescription, parent.ZUSERNAME AS parentUsername
      FROM ZACCOUNT account
      LEFT JOIN ZACCOUNTTYPE type ON type.Z_PK = account.ZACCOUNTTYPE
      LEFT JOIN ZACCOUNT parent ON parent.Z_PK = account.ZPARENTACCOUNT
      LEFT JOIN ZACCOUNTTYPE parentType ON parentType.Z_PK = parent.ZACCOUNTTYPE
      WHERE account.ZIDENTIFIER = ?
    `);
    const propertyQuery = database.prepare(
      "SELECT ZVALUE AS value FROM ZACCOUNTPROPERTY WHERE ZOWNER = ? AND ZKEY = ?",
    );
    for (const identifier of identifiers) {
      const raw = accountQuery.get(identifier);
      if (raw === undefined) continue;
      const row: AccountRow = {
        pk: Number(raw.pk),
        type: textOrNull(raw.type),
        description: textOrNull(raw.description),
        username: textOrNull(raw.username),
        parentPk: numberOrNull(raw.parentPk),
        parentType: textOrNull(raw.parentType),
        parentDescription: textOrNull(raw.parentDescription),
        parentUsername: textOrNull(raw.parentUsername),
      };
      const kind = kindFor(row);
      const owners = row.parentPk === null ? [row.pk] : [row.pk, row.parentPk];
      const property = (key: string) => {
        for (const owner of owners) {
          const value = propertyQuery.get(owner, key)?.value;
          if (value !== undefined && value !== null) return propertyValue(value);
        }
        return null;
      };
      let fullName: string | null = null;
      for (const key of FULL_NAME_PROPERTY_KEYS) fullName ??= nameIn(property(key));
      let identities = identitiesInAliases(property(EMAIL_ALIASES_KEY), fullName);
      if (identities.length === 0) {
        const keys = kind === "icloud" ? [ICLOUD_ADDRESS_KEY] : SINGLE_ADDRESS_KEYS;
        for (const key of keys) {
          if (identities.length > 0) break;
          identities = addressesIn(property(key)).map((address) => ({ name: fullName, address }));
        }
      }
      accounts.set(identifier, {
        name: row.description ?? row.parentDescription ?? row.username ?? row.parentUsername,
        kind,
        identities: uniqueIdentities(identities),
      });
    }
  } finally {
    database.close();
  }
  return accounts;
}

/**
 * The Mailbox Behaviours keys Mail keeps on an account, as seen on macOS 27.2.1. Each holds the
 * mailbox's path, or a path ending in a special-use token such as `[Gmail]/\AllMail`. Mail keeps
 * no such key for Sent or Junk here, so those are not read.
 */
const BEHAVIOUR_KEYS = {
  archive: "ArchiveMailboxName",
  trash: "TrashMailboxName",
  drafts: "DraftsMailboxName",
} as const;

export type BehaviourRole = keyof typeof BEHAVIOUR_KEYS;

/**
 * The mailbox each account's Mailbox Behaviours name for Archive, Trash and Drafts, when the
 * account or its parent account keeps the setting. The database is opened read-only.
 */
export function readMailboxBehaviours(
  databasePath: string,
  identifiers: ReadonlyArray<string>,
): ReadonlyMap<string, ReadonlyMap<BehaviourRole, string>> {
  const behaviours = new Map<string, ReadonlyMap<BehaviourRole, string>>();
  if (identifiers.length === 0) return behaviours;
  const database = new DatabaseSync(databasePath, { readOnly: true, timeout: 1_000 });
  try {
    const ownersQuery = database.prepare(
      "SELECT account.Z_PK AS pk, account.ZPARENTACCOUNT AS parentPk FROM ZACCOUNT account WHERE account.ZIDENTIFIER = ?",
    );
    const propertyQuery = database.prepare(
      "SELECT ZVALUE AS value FROM ZACCOUNTPROPERTY WHERE ZOWNER = ? AND ZKEY = ?",
    );
    for (const identifier of identifiers) {
      const row = ownersQuery.get(identifier);
      if (row === undefined) continue;
      const parentPk = numberOrNull(row.parentPk);
      const owners = parentPk === null ? [Number(row.pk)] : [Number(row.pk), parentPk];
      const found = new Map<BehaviourRole, string>();
      for (const [role, key] of Object.entries(BEHAVIOUR_KEYS) as Array<[BehaviourRole, string]>) {
        for (const owner of owners) {
          const value = textOrNull(propertyValue(propertyQuery.get(owner, key)?.value));
          if (value === null) continue;
          found.set(role, value);
          break;
        }
      }
      if (found.size > 0) behaviours.set(identifier, found);
    }
  } finally {
    database.close();
  }
  return behaviours;
}
