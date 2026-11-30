import type { AccountId, SendingIdentity } from "@mailbridge/contracts";

import type { MailboxCatalog } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { textColumn } from "./messageRows.ts";

const SENT_SAMPLE = 200;

/** How an account signs its mail, read from what it has already sent. */
export interface SentIdentity {
  /** The display name used most on the account's own addresses. */
  readonly fullName: string | null;
  /** Sender addresses, most used first, each with the name used most on it. */
  readonly identities: ReadonlyArray<SendingIdentity>;
}

interface SenderCount {
  readonly address: string;
  count: number;
  readonly names: Map<string, number>;
}

function mostUsed(counts: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function sentSenders(store: OpenMailStore, mailboxRowId: number, isLabel: boolean) {
  const sql = isLabel
    ? `SELECT a.address AS address, a.comment AS name FROM labels l
       JOIN messages m ON m.ROWID = l.message_id JOIN addresses a ON a.ROWID = m.sender
       WHERE l.mailbox_id = ? AND m.deleted = 0 ORDER BY m.date_received DESC LIMIT ${SENT_SAMPLE}`
    : `SELECT a.address AS address, a.comment AS name FROM messages m INDEXED BY messages_mailbox_date_received_index
       JOIN addresses a ON a.ROWID = m.sender
       WHERE m.mailbox = ? AND m.deleted = 0 ORDER BY m.date_received DESC LIMIT ${SENT_SAMPLE}`;
  return store.statement(sql).all(mailboxRowId);
}

/**
 * Each account's sender name and addresses as its recent sent messages show them. Used when the
 * macOS accounts database has no name or no identity for an account.
 */
export function readSentIdentities(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  knownAddresses: ReadonlyMap<AccountId, ReadonlyArray<SendingIdentity>>,
): ReadonlyMap<AccountId, SentIdentity> {
  const identities = new Map<AccountId, SentIdentity>();
  for (const account of catalog.accounts) {
    const senders = new Map<string, SenderCount>();
    const sentMailboxes = catalog.mailboxes.filter(
      (mailbox) => mailbox.accountId === account.id && mailbox.visible && mailbox.role === "sent",
    );
    for (const mailbox of sentMailboxes) {
      for (const row of sentSenders(store, mailbox.rowId, mailbox.sourceRowId !== null)) {
        const address = textColumn(row, "address")?.trim() ?? "";
        if (address === "") continue;
        const id = address.toLowerCase();
        const entry = senders.get(id) ?? { address, count: 0, names: new Map<string, number>() };
        entry.count += 1;
        const name = textColumn(row, "name")?.trim() ?? "";
        if (name !== "" && name.toLowerCase() !== id) {
          entry.names.set(name, (entry.names.get(name) ?? 0) + 1);
        }
        senders.set(id, entry);
      }
    }
    const ranked = [...senders.values()].toSorted((left, right) => right.count - left.count);
    const own = new Set(
      (knownAddresses.get(account.id) ?? []).map((identity) => identity.address.toLowerCase()),
    );
    const signing =
      own.size === 0 ? ranked : ranked.filter((entry) => own.has(entry.address.toLowerCase()));
    const names = new Map<string, number>();
    for (const entry of signing) {
      for (const [name, count] of entry.names) names.set(name, (names.get(name) ?? 0) + count);
    }
    const fullName = mostUsed(names);
    identities.set(account.id, {
      fullName,
      identities: ranked.map((entry) => ({
        name: mostUsed(entry.names) ?? fullName,
        address: entry.address,
      })),
    });
  }
  return identities;
}
