import type { Address } from "@mailbridge/contracts";

import { isValidAddress } from "../lib/addresses";

interface KnownAddress {
  readonly address: Address;
  seen: number;
}

const MAX_SUGGESTIONS = 6;
const known = new Map<string, KnownAddress>();

/** Addresses seen in loaded mail, so the compose fields can suggest them. */
export function rememberAddresses(addresses: ReadonlyArray<Address>) {
  for (const address of addresses) {
    if (!isValidAddress(address.address)) continue;
    const id = address.address.toLowerCase();
    const existing = known.get(id);
    if (existing === undefined) {
      known.set(id, { address, seen: 1 });
      continue;
    }
    existing.seen += 1;
  }
}

export function suggestAddresses(
  query: string,
  exclude: ReadonlyArray<Address>,
): ReadonlyArray<Address> {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const excluded = new Set(exclude.map((address) => address.address.toLowerCase()));
  const matches: Array<KnownAddress> = [];
  for (const [id, entry] of known) {
    if (excluded.has(id)) continue;
    const name = entry.address.name?.toLowerCase() ?? "";
    const nameWords = name.split(/\s+/);
    const matchesName =
      nameWords.some((word) => word.startsWith(needle)) || name.startsWith(needle);
    if (matchesName || id.startsWith(needle)) matches.push(entry);
  }
  matches.sort((left, right) => right.seen - left.seen);
  return matches.slice(0, MAX_SUGGESTIONS).map((entry) => entry.address);
}
