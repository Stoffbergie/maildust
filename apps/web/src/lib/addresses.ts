import type { Address } from "@mailbridge/contracts";

const ADDRESS_PATTERN = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const NAME_AND_ADDRESS = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/;

export function isValidAddress(address: string): boolean {
  return ADDRESS_PATTERN.test(address);
}

/** Reads `Name <a@b.c>`, `"Name" <a@b.c>` or a bare address. */
export function parseAddress(input: string): Address | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const match = NAME_AND_ADDRESS.exec(trimmed);
  if (match !== null) {
    const name = (match[1] ?? "").trim();
    const address = (match[2] ?? "").trim();
    return { name: name === "" ? null : name, address };
  }
  return { name: null, address: trimmed };
}

/** Splits pasted text such as `a@b.c, Name <d@e.f>; g@h.i` into addresses. */
export function parseAddressList(input: string): ReadonlyArray<Address> {
  const parts: Array<string> = [];
  let current = "";
  let insideAngle = false;
  let insideQuote = false;
  for (const character of input) {
    if (character === '"') insideQuote = !insideQuote;
    if (character === "<") insideAngle = true;
    if (character === ">") insideAngle = false;
    const separates =
      !insideAngle &&
      !insideQuote &&
      (character === "," || character === ";" || character === "\n");
    if (separates) {
      parts.push(current);
      current = "";
    } else {
      current += character;
    }
  }
  parts.push(current);
  const addresses: Array<Address> = [];
  for (const part of parts) {
    const address = parseAddress(part);
    if (address !== null) addresses.push(address);
  }
  return addresses;
}

const UNKNOWN_SENDER = "Unknown sender";

/** Whether this is a real address. The store reports a sender it has no address for as a stand-in. */
export function hasAddress(address: Address): boolean {
  return address.address.includes("@");
}

export function displayName(address: Address): string {
  if (address.name !== null && address.name.trim() !== "") return address.name;
  if (!hasAddress(address)) return UNKNOWN_SENDER;
  return address.address;
}

/** A name stored as "Last, First", the way company directories write them. */
const LAST_COMMA_FIRST = /^[^,]+,\s*([^,\s][^,]*)$/;

/** The first name, the part of an address before the `@`, or the first word of a name. */
export function shortName(address: Address): string {
  const name = displayName(address);
  if (name.includes("@")) return name.split("@")[0] ?? name;
  const given = LAST_COMMA_FIRST.exec(name)?.[1] ?? name;
  return given.split(" ")[0] ?? given;
}

export function formatAddress(address: Address): string {
  if (!hasAddress(address)) return displayName(address);
  if (address.name === null || address.name === "") return address.address;
  return `${address.name} <${address.address}>`;
}

export function formatAddressList(addresses: ReadonlyArray<Address>): string {
  return addresses.map(formatAddress).join(", ");
}

export function initials(address: Address): string {
  const name = displayName(address).replace(/@.*/, "");
  const words = name.split(/[\s._-]+/).filter((word) => word !== "");
  const first = words[0]?.[0] ?? "?";
  const second = words.length > 1 ? (words.at(-1)?.[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

const TINT_COUNT = 10;

/** One of the ten monogram tints, chosen from the address so a sender always gets the same one. */
export function tintIndex(address: Address): number {
  let hash = 0;
  for (const character of address.address.toLowerCase()) {
    hash = (hash * 31 + character.charCodeAt(0)) | 0;
  }
  return Math.abs(hash) % TINT_COUNT;
}

export function sameAddress(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}
