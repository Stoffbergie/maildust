// @effect-diagnostics nodeBuiltinImport:off -- macOS keeps its accounts in SQLite and node:sqlite reads it without a native build.
import { DatabaseSync } from "node:sqlite";

import type { AccountKind } from "@mailbridge/contracts";
import { parseBuffer } from "bplist-parser";

export interface AppleAccount {
  readonly name: string | null;
  readonly kind: AccountKind | null;
  readonly addresses: ReadonlyArray<string>;
  /** The sender name: Mail's own Full Name for the account, else the account's owner. */
  readonly fullName: string | null;
}

/** Properties that hold the account's own addresses, each a keyed-archiver plist. */
const ADDRESS_PROPERTY_KEYS = [
  "IdentityEmailAddress",
  "EmailAliases",
  "DAAccountEmailAddress",
  "ASAccountEmailAddresses",
  "primaryEmail",
  "appleIDAliases",
  "appleId",
];

/** Mail's Full Name setting first, then the name macOS keeps for the account's owner. */
const FULL_NAME_PROPERTY_KEYS = ["FullUserName", "ACPropertyFullName"];

const KEYED_ARCHIVER_NULL = "$null";

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

interface AccountRow {
  readonly pk: number;
  readonly identifier: string;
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

/** The strings a property's plist holds, unwrapping a keyed archive. */
function stringsInPlist(value: unknown): ReadonlyArray<string> {
  if (!(value instanceof Uint8Array)) return [];
  let root: unknown;
  try {
    [root] = parseBuffer(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  } catch {
    return [];
  }
  const candidates: Array<unknown> = [];
  if (typeof root === "object" && root !== null && "$objects" in root) {
    const objects = root.$objects;
    if (Array.isArray(objects)) candidates.push(...objects);
  } else {
    candidates.push(root);
  }
  return candidates.filter(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate !== KEYED_ARCHIVER_NULL,
  );
}

function addressesInPlist(value: unknown): ReadonlyArray<string> {
  return stringsInPlist(value).filter((candidate) => EMAIL_PATTERN.test(candidate));
}

function nameInPlist(value: unknown): string | null {
  for (const candidate of stringsInPlist(value)) {
    const name = textOrNull(candidate);
    if (name !== null && !EMAIL_PATTERN.test(name)) return name;
  }
  return null;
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

function uniqueAddresses(addresses: ReadonlyArray<string>, kind: AccountKind | null) {
  const seen = new Set<string>();
  const unique: Array<string> = [];
  for (const address of addresses) {
    const normalized = address.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(address);
  }
  if (kind !== "icloud") return unique;
  const isAppleMailAddress = (address: string) => /@(icloud|me|mac)\.com$/i.test(address);
  return [...unique.filter(isAppleMailAddress), ...unique.filter((a) => !isAppleMailAddress(a))];
}

/**
 * Reads names, kinds and addresses for the given account ids from the macOS accounts database.
 * Mail's own index has none of these. The database is opened read-only.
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
      SELECT account.Z_PK AS pk, account.ZIDENTIFIER AS identifier, type.ZIDENTIFIER AS type,
        account.ZACCOUNTDESCRIPTION AS description, account.ZUSERNAME AS username,
        parent.Z_PK AS parentPk, parentType.ZIDENTIFIER AS parentType,
        parent.ZACCOUNTDESCRIPTION AS parentDescription, parent.ZUSERNAME AS parentUsername
      FROM ZACCOUNT account
      LEFT JOIN ZACCOUNTTYPE type ON type.Z_PK = account.ZACCOUNTTYPE
      LEFT JOIN ZACCOUNT parent ON parent.Z_PK = account.ZPARENTACCOUNT
      LEFT JOIN ZACCOUNTTYPE parentType ON parentType.Z_PK = parent.ZACCOUNTTYPE
      WHERE account.ZIDENTIFIER = ?
    `);
    const keyPlaceholders = ADDRESS_PROPERTY_KEYS.map(() => "?").join(", ");
    const propertyQuery = database.prepare(
      `SELECT ZVALUE AS value FROM ZACCOUNTPROPERTY WHERE ZOWNER = ? AND ZKEY IN (${keyPlaceholders})`,
    );
    const namedPropertyQuery = database.prepare(
      "SELECT ZVALUE AS value FROM ZACCOUNTPROPERTY WHERE ZOWNER = ? AND ZKEY = ?",
    );
    for (const identifier of identifiers) {
      const raw = accountQuery.get(identifier);
      if (raw === undefined) continue;
      const row: AccountRow = {
        pk: Number(raw.pk),
        identifier,
        type: textOrNull(raw.type),
        description: textOrNull(raw.description),
        username: textOrNull(raw.username),
        parentPk: numberOrNull(raw.parentPk),
        parentType: textOrNull(raw.parentType),
        parentDescription: textOrNull(raw.parentDescription),
        parentUsername: textOrNull(raw.parentUsername),
      };
      const kind = kindFor(row);
      const addresses: Array<string> = [];
      const owners = row.parentPk === null ? [row.pk] : [row.pk, row.parentPk];
      for (const owner of owners) {
        for (const property of propertyQuery.all(owner, ...ADDRESS_PROPERTY_KEYS)) {
          addresses.push(...addressesInPlist(property.value));
        }
      }
      const username = row.username ?? row.parentUsername;
      if (username !== null && EMAIL_PATTERN.test(username)) addresses.push(username);
      let fullName: string | null = null;
      for (const key of FULL_NAME_PROPERTY_KEYS) {
        for (const owner of owners) {
          fullName ??= nameInPlist(namedPropertyQuery.get(owner, key)?.value);
        }
      }
      accounts.set(identifier, {
        name: row.description ?? row.parentDescription ?? username,
        kind,
        addresses: uniqueAddresses(addresses, kind),
        fullName,
      });
    }
  } finally {
    database.close();
  }
  return accounts;
}
