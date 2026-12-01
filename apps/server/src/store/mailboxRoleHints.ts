// @effect-diagnostics nodeBuiltinImport:off -- Mail's own settings files are read synchronously while the catalog is built, and only when they change.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import * as NodePath from "node:path";

import type { MailboxRole } from "@mailbridge/contracts";

import { type BehaviourRole, readMailboxBehaviours } from "./appleAccounts.ts";

/**
 * What Mail itself records about which mailbox an account uses for each job, beyond the names:
 * the account's Mailbox Behaviours, and the IMAP special-use flags the server announced.
 */
export interface RoleHints {
  /** Mailbox Behaviours by role: a path joined with "/", whose last part may be a token. */
  readonly behaviours: ReadonlyMap<BehaviourRole, string>;
  /** The role a special-use flag gives each mailbox, by its path joined with "/". */
  readonly specialUse: ReadonlyMap<string, MailboxRole>;
}

export const NO_HINTS: RoleHints = { behaviours: new Map(), specialUse: new Map() };

/**
 * Bits of `IMAPMailboxAttributes` in Mail's `.mboxCache.plist`, read on macOS 27.2.1 from a
 * Gmail account, whose server announces SPECIAL-USE, and an iCloud account. They follow RFC
 * 6154's order. The \Archive bit was never seen set, so it is not trusted.
 */
const SPECIAL_USE_BITS: ReadonlyArray<readonly [number, MailboxRole]> = [
  [1024, "archive"],
  [4096, "drafts"],
  [16384, "junk"],
  [32768, "sent"],
  [65536, "trash"],
];

const MBOX_CACHE_FILE = ".mboxCache.plist";
const MAX_PLIST_BYTES = 4 * 1024 * 1024;
const MAX_MAILBOX_DEPTH = 12;

interface Cached<T> {
  readonly modifiedAt: number;
  readonly value: T;
}

const specialUseCache = new Map<string, Cached<ReadonlyMap<string, MailboxRole>>>();
let behavioursCache:
  | (Cached<ReadonlyMap<string, ReadonlyMap<BehaviourRole, string>>> & { readonly key: string })
  | null = null;

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function roleForBits(bits: number): MailboxRole | null {
  for (const [bit, role] of SPECIAL_USE_BITS) {
    if ((bits & bit) !== 0) return role;
  }
  return null;
}

/** Walks `mboxes` and each mailbox's `IMAPMailboxChildren`, by path, to a bounded depth. */
function collectSpecialUse(
  mailboxes: unknown,
  prefix: ReadonlyArray<string>,
  into: Map<string, MailboxRole>,
): void {
  if (!isRecord(mailboxes) || prefix.length >= MAX_MAILBOX_DEPTH) return;
  for (const [name, info] of Object.entries(mailboxes)) {
    if (!isRecord(info)) continue;
    const component =
      typeof info.MailboxPathComponent === "string" ? info.MailboxPathComponent : name;
    const path = [...prefix, component];
    const bits = info.IMAPMailboxAttributes;
    const role = typeof bits === "number" ? roleForBits(bits) : null;
    if (role !== null) into.set(path.join("/"), role);
    collectSpecialUse(info.IMAPMailboxChildren, path, into);
  }
}

/** Mail's cache is an XML property list; macOS's own `plutil` reads it, with no shell. */
function readSpecialUse(path: string): ReadonlyMap<string, MailboxRole> {
  const roles = new Map<string, MailboxRole>();
  try {
    const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], {
      encoding: "utf8",
      timeout: 2_000,
      maxBuffer: MAX_PLIST_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const root: unknown = JSON.parse(json);
    if (isRecord(root)) collectSpecialUse(root.mboxes, [], roles);
  } catch {
    return roles;
  }
  return roles;
}

function specialUseFor(versionRoot: string, accountId: string) {
  const path = NodePath.join(versionRoot, accountId, MBOX_CACHE_FILE);
  const changedAt = modifiedAt(path);
  if (changedAt === null) return new Map<string, MailboxRole>();
  const cached = specialUseCache.get(path);
  if (cached !== undefined && cached.modifiedAt === changedAt) return cached.value;
  const value = readSpecialUse(path);
  specialUseCache.set(path, { modifiedAt: changedAt, value });
  return value;
}

function behavioursFor(versionRoot: string, accountIds: ReadonlyArray<string>) {
  const databasePath = NodePath.join(versionRoot, "..", "..", "Accounts", "Accounts4.sqlite");
  const changedAt = Math.max(modifiedAt(databasePath) ?? 0, modifiedAt(`${databasePath}-wal`) ?? 0);
  if (changedAt === 0) return new Map<string, ReadonlyMap<BehaviourRole, string>>();
  const key = accountIds.join(",");
  if (
    behavioursCache !== null &&
    behavioursCache.modifiedAt === changedAt &&
    behavioursCache.key === key
  ) {
    return behavioursCache.value;
  }
  let value: ReadonlyMap<string, ReadonlyMap<BehaviourRole, string>> = new Map();
  try {
    value = readMailboxBehaviours(databasePath, accountIds);
  } catch {
    value = new Map();
  }
  behavioursCache = { modifiedAt: changedAt, key, value };
  return value;
}

/** What Mail records for each account's special mailboxes, read again only when it changes. */
export function readRoleHints(
  versionRoot: string,
  accountIds: ReadonlyArray<string>,
): ReadonlyMap<string, RoleHints> {
  const behaviours = behavioursFor(versionRoot, accountIds);
  const hints = new Map<string, RoleHints>();
  for (const accountId of accountIds) {
    hints.set(accountId, {
      behaviours: behaviours.get(accountId) ?? new Map(),
      specialUse: specialUseFor(versionRoot, accountId),
    });
  }
  return hints;
}
