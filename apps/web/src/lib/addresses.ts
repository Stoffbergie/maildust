import type { Address, ConversationSummary } from "@maildust/contracts";
import { headerDisplayText } from "@maildust/shared/encodedWords";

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

/** A name to draw, cleaned of control and direction characters; the address keeps the original. */
export function displayName(address: Address): string {
  const name = address.name === null ? "" : headerDisplayText(address.name);
  if (name !== "") return name;
  if (!hasAddress(address)) return UNKNOWN_SENDER;
  return address.address;
}

/** Words that follow a comma in a name without being a first name: suffixes and company forms. */
const NOT_GIVEN_NAMES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "phd",
  "md",
  "esq",
  "inc",
  "llc",
  "llp",
  "ltd",
  "plc",
  "corp",
  "co",
  "gmbh",
  "ag",
  "kg",
  "sa",
  "sas",
  "sarl",
  "srl",
  "spa",
  "bv",
  "nv",
  "ab",
  "oy",
  "pty",
]);
const GIVEN_NAME = /^\p{L}[\p{L}\p{M}'’-]*$/u;

function firstWord(text: string): string {
  return text.trim().split(/\s+/)[0] ?? "";
}

/**
 * The first name of a name stored as "Last, First", the way company directories write them, or
 * null when what follows the comma is a suffix or a company form, as in "Acme, Inc.".
 */
function givenNameAfterComma(name: string): string | null {
  const parts = name.split(",");
  if (parts.length !== 2) return null;
  const given = firstWord(parts[1] ?? "");
  if (!GIVEN_NAME.test(given)) return null;
  if (NOT_GIVEN_NAMES.has(given.toLowerCase())) return null;
  return given;
}

/** The first name, the part of an address before the `@`, or the first word of a name. */
export function shortName(address: Address): string {
  const name = displayName(address);
  if (name.includes("@")) return name.split("@")[0] ?? name;
  const given = givenNameAfterComma(name);
  if (given !== null) return given;
  const first = firstWord(name).replace(/,$/, "");
  return first === "" ? name : first;
}

/**
 * An address as written, `Name <address>`, with the name decoded but not cleaned for display: it
 * goes into what is sent, such as a forward's From line or a reply's attribution.
 */
export function formatAddress(address: Address): string {
  const name = address.name?.trim() ?? "";
  if (!hasAddress(address)) return name === "" ? UNKNOWN_SENDER : name;
  if (name === "") return address.address;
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

/** Whose icon leads a list row: the first recipient in Sent and Drafts, else the sender. */
export function leadingAddress(row: ConversationSummary): Address {
  return row.recipients?.[0] ?? row.latest.from;
}
