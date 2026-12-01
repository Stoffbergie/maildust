// @effect-diagnostics nodeBuiltinImport:off -- A damaged name is read again from the head of one message file, once per name.
import * as NodeFs from "node:fs";

import { decodeEncodedWords } from "@mailbridge/shared/encodedWords";

import { messageDataDirectory } from "./emlxMessage.ts";
import type { CatalogMailbox } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { numberColumn, textColumn } from "./messageRows.ts";

const HEADER_BYTES = 64 * 1024;
const REPLACEMENT_CHARACTER = "�";
const FOLDED_LINE = /\r?\n(?=[ \t])/g;
const FROM_HEADER = /^from:(.*)$/im;
const DISPLAY_BEFORE_ADDRESS = /^(.*?)<[^>]*>\s*$/;
const SURROUNDING_QUOTES = /^\s*"(.*)"\s*$/;

interface KnownRepairs {
  readonly lastAddressRowId: number;
  readonly names: ReadonlyMap<string, string>;
}

const repairsByStore = new WeakMap<OpenMailStore, KnownRepairs>();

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

function fromDisplayName(head: string): string | null {
  const headerEnd = head.search(/\r?\n\r?\n/);
  const headers = (headerEnd < 0 ? head : head.slice(0, headerEnd)).replace(FOLDED_LINE, "");
  const fromValue = FROM_HEADER.exec(headers)?.[1];
  if (fromValue === undefined) return null;
  const display = DISPLAY_BEFORE_ADDRESS.exec(fromValue)?.[1];
  if (display === undefined) return null;
  const unquoted = SURROUNDING_QUOTES.exec(display)?.[1] ?? display;
  const name = decodeEncodedWords(unquoted).trim();
  if (name === "" || name.includes(REPLACEMENT_CHARACTER)) return null;
  return name;
}

/** The display name in the From header of the sender's newest message, read from its file. */
function nameFromSentMessage(
  store: OpenMailStore,
  mailboxes: ReadonlyMap<number, CatalogMailbox>,
  addressRowId: number,
): string | null {
  const row = store
    .statement(
      `SELECT ROWID AS rowId, mailbox AS mailboxRowId FROM messages INDEXED BY messages_sender_index
       WHERE sender = ? AND deleted = 0 ORDER BY ROWID DESC LIMIT 1`,
    )
    .get(addressRowId);
  if (row === undefined) return null;
  const rowId = numberColumn(row, "rowId");
  const mailbox = mailboxes.get(numberColumn(row, "mailboxRowId"));
  if (mailbox === undefined) return null;
  const directory = messageDataDirectory(store.location, mailbox, rowId);
  const head =
    headOfFile(`${directory}/Messages/${rowId}.emlx`) ??
    headOfFile(`${directory}/Messages/${rowId}.partial.emlx`);
  if (head === null) return null;
  return fromDisplayName(head);
}

/**
 * Display names Mail stored with encoded words it only half decoded, keyed by the stored text,
 * with the name read again from a message the address sent. Decoding the stored text cannot
 * bring such a name back: Mail replaced the bytes of a character split across two words.
 * New addresses are looked at as they appear.
 */
export function storedNameRepairs(
  store: OpenMailStore,
  mailboxes: ReadonlyMap<number, CatalogMailbox>,
): ReadonlyMap<string, string> {
  const known = repairsByStore.get(store) ?? { lastAddressRowId: 0, names: new Map() };
  const newest = store.statement("SELECT max(ROWID) AS n FROM addresses").get();
  const newestRowId = newest === undefined ? 0 : numberColumn(newest, "n");
  if (newestRowId <= known.lastAddressRowId) return known.names;
  const names = new Map(known.names);
  const undecoded = store
    .statement(
      "SELECT ROWID AS rowId, comment FROM addresses WHERE ROWID > ? AND comment LIKE '%=?%'",
    )
    .all(known.lastAddressRowId);
  for (const row of undecoded) {
    const stored = textColumn(row, "comment");
    if (stored === null) continue;
    if (!decodeEncodedWords(stored).includes(REPLACEMENT_CHARACTER)) continue;
    const repaired = nameFromSentMessage(store, mailboxes, numberColumn(row, "rowId"));
    if (repaired !== null) names.set(stored, repaired);
  }
  repairsByStore.set(store, { lastAddressRowId: newestRowId, names });
  return names;
}
