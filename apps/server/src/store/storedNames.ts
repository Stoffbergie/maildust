// @effect-diagnostics nodeBuiltinImport:off -- A damaged name is read again from the head of one message file, a few at a time.
import * as NodeFs from "node:fs";

import { decodeEncodedWords } from "@maildust/shared/encodedWords";

import { messageDataDirectory } from "./emlxMessage.ts";
import type { CatalogMailbox } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { numberColumn, textColumn } from "./messageRows.ts";

const HEADER_BYTES = 64 * 1024;
const MAX_FROM_HEADER_LENGTH = 2_000;
const REPLACEMENT_CHARACTER = "�";
const FOLDED_LINE = /\r?\n(?=[ \t])/g;
const FROM_HEADER = /^from:(.*)$/im;
/** Names repaired in one pass; the rest wait for the next. */
const REPAIRS_PER_PASS = 10;
/** A name whose message file is not there yet is tried again, at most this many times. */
const MAX_ATTEMPTS = 5;
const RETRY_AFTER_MILLIS = 60_000;

interface PendingRepair {
  readonly addressRowId: number;
  readonly address: string;
  readonly stored: string;
  readonly attempts: number;
  readonly nextAttemptAt: number;
}

interface RepairState {
  lastAddressRowId: number;
  readonly names: Map<string, string>;
  readonly pending: Map<number, PendingRepair>;
}

const stateByStore = new WeakMap<OpenMailStore, RepairState>();

function stateFor(store: OpenMailStore): RepairState {
  const existing = stateByStore.get(store);
  if (existing !== undefined) return existing;
  const created: RepairState = { lastAddressRowId: 0, names: new Map(), pending: new Map() };
  stateByStore.set(store, created);
  return created;
}

/** How a repaired name is found: by the address it belongs to and the text Mail stored. */
export function repairKey(address: string, stored: string): string {
  return `${address.trim().toLowerCase()}\n${stored}`;
}

function headOfFile(path: string): string | null {
  let descriptor: number;
  try {
    descriptor = NodeFs.openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const length = NodeFs.readSync(descriptor, buffer, 0, HEADER_BYTES, 0);
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    NodeFs.closeSync(descriptor);
  }
}

function withoutSurroundingQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** The From header's display name and address, read from the head of a message file. */
function fromHeaderOf(head: string): { readonly name: string; readonly address: string } | null {
  const headerEnd = head.search(/\r?\n\r?\n/);
  const headers = (headerEnd < 0 ? head : head.slice(0, headerEnd)).replace(FOLDED_LINE, "");
  const fromValue = FROM_HEADER.exec(headers)?.[1]?.trim();
  if (fromValue === undefined || fromValue.length > MAX_FROM_HEADER_LENGTH) return null;
  const addressStart = fromValue.lastIndexOf("<");
  if (addressStart < 0 || !fromValue.endsWith(">")) return null;
  const address = fromValue.slice(addressStart + 1, -1).trim();
  const name = decodeEncodedWords(
    withoutSurroundingQuotes(fromValue.slice(0, addressStart)),
  ).trim();
  return { name, address };
}

/**
 * The display name in the From header of the newest message this address sent, when that header
 * names the same address and decodes cleanly.
 */
function nameFromSentMessage(
  store: OpenMailStore,
  mailboxes: ReadonlyMap<number, CatalogMailbox>,
  repair: PendingRepair,
): string | null {
  const row = store
    .statement(
      `SELECT ROWID AS rowId, mailbox AS mailboxRowId FROM messages INDEXED BY messages_sender_index
       WHERE sender = ? AND deleted = 0 ORDER BY ROWID DESC LIMIT 1`,
    )
    .get(repair.addressRowId);
  if (row === undefined) return null;
  const rowId = numberColumn(row, "rowId");
  const mailbox = mailboxes.get(numberColumn(row, "mailboxRowId"));
  if (mailbox === undefined) return null;
  const directory = messageDataDirectory(store.location, mailbox, rowId);
  const head =
    headOfFile(`${directory}/Messages/${rowId}.emlx`) ??
    headOfFile(`${directory}/Messages/${rowId}.partial.emlx`);
  if (head === null) return null;
  const from = fromHeaderOf(head);
  if (from === null || from.address.toLowerCase() !== repair.address.toLowerCase()) return null;
  if (from.name === "" || from.name.includes(REPLACEMENT_CHARACTER)) return null;
  return from.name;
}

function findNewDamagedNames(store: OpenMailStore, state: RepairState, nowMillis: number) {
  const newest = store.statement("SELECT max(ROWID) AS n FROM addresses").get();
  const newestRowId = newest === undefined ? 0 : numberColumn(newest, "n");
  if (newestRowId <= state.lastAddressRowId) return;
  const undecoded = store
    .statement(
      "SELECT ROWID AS rowId, address, comment FROM addresses WHERE ROWID > ? AND comment LIKE '%=?%'",
    )
    .all(state.lastAddressRowId);
  for (const row of undecoded) {
    const stored = textColumn(row, "comment");
    const address = textColumn(row, "address");
    if (stored === null || address === null) continue;
    if (!decodeEncodedWords(stored).includes(REPLACEMENT_CHARACTER)) continue;
    const addressRowId = numberColumn(row, "rowId");
    state.pending.set(addressRowId, {
      addressRowId,
      address,
      stored,
      attempts: 0,
      nextAttemptAt: nowMillis,
    });
  }
  state.lastAddressRowId = newestRowId;
}

function tryRepair(
  store: OpenMailStore,
  mailboxes: ReadonlyMap<number, CatalogMailbox>,
  repair: PendingRepair,
): string | null {
  try {
    return nameFromSentMessage(store, mailboxes, repair);
  } catch {
    return null;
  }
}

/**
 * The display names repaired so far, keyed by `repairKey`. Reading them does no work; the map
 * fills as `repairSomeNames` runs, and until then a damaged name shows as Mail stored it.
 */
export function storedNameRepairs(store: OpenMailStore): ReadonlyMap<string, string> {
  return stateFor(store).names;
}

/**
 * Repairs a few display names Mail stored with encoded words it only half decoded. Decoding the
 * stored text cannot bring such a name back, because Mail replaced the bytes of a character split
 * across two words, so it is read again from a message the address sent. A name whose message
 * file cannot be read yet is tried again later, a few times. Returns whether repairs are still
 * pending. Never throws.
 */
export function repairSomeNames(
  store: OpenMailStore,
  mailboxes: ReadonlyMap<number, CatalogMailbox>,
  nowMillis: number,
): boolean {
  const state = stateFor(store);
  try {
    findNewDamagedNames(store, state, nowMillis);
  } catch {
    return false;
  }
  const due = [...state.pending.values()]
    .filter((repair) => repair.nextAttemptAt <= nowMillis)
    .slice(0, REPAIRS_PER_PASS);
  for (const repair of due) {
    const repaired = tryRepair(store, mailboxes, repair);
    if (repaired !== null) {
      state.names.set(repairKey(repair.address, repair.stored), repaired);
      state.pending.delete(repair.addressRowId);
      continue;
    }
    const attempts = repair.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      state.pending.delete(repair.addressRowId);
      continue;
    }
    state.pending.set(repair.addressRowId, {
      ...repair,
      attempts,
      nextAttemptAt: nowMillis + RETRY_AFTER_MILLIS * attempts,
    });
  }
  return state.pending.size > 0;
}
