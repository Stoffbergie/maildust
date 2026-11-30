import type { Account, AccountId } from "@mailbridge/contracts";

const PROVIDER_DOMAINS = new Set([
  "gmail",
  "googlemail",
  "icloud",
  "me",
  "mac",
  "outlook",
  "hotmail",
  "live",
  "msn",
  "yahoo",
  "proton",
  "protonmail",
  "fastmail",
]);

function domainLabel(address: string): string {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const parts = domain.split(".");
  if (parts.length <= 2) return parts[0] ?? domain;
  return parts.at(-2) ?? domain;
}

function localPart(address: string): string {
  return address.slice(0, address.lastIndexOf("@"));
}

function candidateFor(account: Account): string {
  const name = account.name.trim();
  if (!name.includes("@")) return name;
  const domain = domainLabel(name);
  if (PROVIDER_DOMAINS.has(domain)) return localPart(name);
  return domain;
}

/**
 * Short, distinct names for the accounts, for split tabs and the account marker on a row. An
 * account named by its address goes by its domain, or by the part before the @ on a mail
 * provider's domain; two that would read the same keep their full names.
 */
export function shortAccountNames(
  accounts: ReadonlyArray<Account>,
): ReadonlyMap<AccountId, string> {
  const candidates = accounts.map((account) => [account, candidateFor(account)] as const);
  const counts = new Map<string, number>();
  for (const [, candidate] of candidates) {
    const key = candidate.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    candidates.map(([account, candidate]) => {
      const unique = (counts.get(candidate.toLowerCase()) ?? 0) === 1;
      return [account.id, unique ? candidate : account.name];
    }),
  );
}
