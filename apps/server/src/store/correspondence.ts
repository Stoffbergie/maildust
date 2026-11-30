import type { AccountId, CorrespondentHistory, IdentityUsage } from "@mailbridge/contracts";

import type { MailboxCatalog } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { idsParameter, isoFromUnixSeconds } from "./messageRows.ts";

/** Senders seen this often in an account's Sent mailboxes count as the user's own addresses. */
const MIN_SENT_TO_COUNT_AS_OWN = 2;

interface Usage {
  sentCount: number;
  lastSent: number;
  receivedCount: number;
  lastReceived: number;
}

interface Correspondent {
  readonly identities: Map<string, Usage>;
  readonly names: Map<string, number>;
}

interface AddressRow {
  readonly address: string;
  readonly name: string;
}

/**
 * Every exchange between the user's own addresses and everyone else, folded into counts per
 * correspondent. Built once from the store and then grown from the rows the watcher reports.
 */
export interface CorrespondenceIndex {
  /** The user's own addresses, lower case, with the account that sends from each. */
  readonly own: ReadonlyMap<string, AccountId | null>;
  readonly ownRowIds: ReadonlyArray<number>;
  readonly addresses: Map<number, AddressRow>;
  readonly correspondents: Map<string, Correspondent>;
  /** `global id|person row|identity row|direction`, so a copy in a second mailbox counts once. */
  readonly seen: Set<string>;
}

const SENT_SENDERS_SQL = `SELECT lower(a.address) AS address, count(*) AS n FROM messages m INDEXED BY messages_mailbox_date_received_index
  JOIN addresses a ON a.ROWID = m.sender WHERE m.mailbox = ? AND m.deleted = 0 GROUP BY lower(a.address)`;
const SENT_LABEL_SENDERS_SQL = `SELECT lower(a.address) AS address, count(*) AS n FROM labels l
  JOIN messages m ON m.ROWID = l.message_id JOIN addresses a ON a.ROWID = m.sender
  WHERE l.mailbox_id = ? AND m.deleted = 0 GROUP BY lower(a.address)`;
const ADDRESSES_SQL = "SELECT ROWID, lower(address), comment FROM addresses";
const MISSING_ADDRESSES_SQL =
  "SELECT ROWID, lower(address), comment FROM addresses WHERE ROWID IN (SELECT value FROM json_each(?))";

const SENT_ROWS_SQL = `SELECT m.global_message_id, m.sender, r.address, coalesce(m.date_sent, m.date_received)
  FROM messages m INDEXED BY messages_sender_index JOIN recipients r ON r.message = m.ROWID
  WHERE m.sender IN (SELECT value FROM json_each(?)) AND m.deleted = 0`;
const RECEIVED_ROWS_SQL = `SELECT m.global_message_id, m.sender, r.address, m.date_received
  FROM recipients r INDEXED BY recipients_address_index JOIN messages m ON m.ROWID = r.message
  WHERE r.address IN (SELECT value FROM json_each(?)) AND m.deleted = 0`;
const CHANGED_ROWS_SQL = `SELECT m.global_message_id, m.sender, r.address, coalesce(m.date_sent, m.date_received), m.date_received
  FROM messages m JOIN recipients r ON r.message = m.ROWID
  WHERE m.ROWID IN (SELECT value FROM json_each(?)) AND m.deleted = 0`;

type ExchangeRow = readonly [globalId: number, sender: number, recipient: number, date: number];

function rowsAsArrays<Row>(store: OpenMailStore, sql: string, ...params: Array<string | number>) {
  const statement = store.statement(sql);
  statement.setReturnArrays(true);
  return statement.all(...params) as unknown as ReadonlyArray<Row>;
}

/**
 * The user's own addresses: every address of every account, and any sender the account's Sent
 * mailboxes show more than once, which catches aliases macOS does not list.
 */
function readOwnAddresses(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  accountAddresses: ReadonlyMap<AccountId, ReadonlyArray<string>>,
): Map<string, AccountId | null> {
  const own = new Map<string, AccountId | null>();
  for (const [accountId, addresses] of accountAddresses) {
    for (const address of addresses) own.set(address.toLowerCase(), accountId);
  }
  for (const mailbox of catalog.mailboxes) {
    if (!mailbox.visible || mailbox.role !== "sent") continue;
    const sql = mailbox.sourceRowId === null ? SENT_SENDERS_SQL : SENT_LABEL_SENDERS_SQL;
    for (const row of store.statement(sql).all(mailbox.rowId)) {
      const address = typeof row.address === "string" ? row.address : "";
      const count = typeof row.n === "number" ? row.n : 0;
      if (address === "" || count < MIN_SENT_TO_COUNT_AS_OWN || own.has(address)) continue;
      own.set(address, mailbox.accountId);
    }
  }
  return own;
}

function readAddresses(store: OpenMailStore): Map<number, AddressRow> {
  const addresses = new Map<number, AddressRow>();
  for (const [rowId, address, name] of rowsAsArrays<readonly [number, string, string | null]>(
    store,
    ADDRESSES_SQL,
  )) {
    addresses.set(rowId, { address, name: name ?? "" });
  }
  return addresses;
}

function addMissingAddresses(
  store: OpenMailStore,
  index: CorrespondenceIndex,
  rowIds: Set<number>,
) {
  const missing = [...rowIds].filter((rowId) => !index.addresses.has(rowId));
  if (missing.length === 0) return;
  for (const [rowId, address, name] of rowsAsArrays<readonly [number, string, string | null]>(
    store,
    MISSING_ADDRESSES_SQL,
    idsParameter(missing),
  )) {
    index.addresses.set(rowId, { address, name: name ?? "" });
  }
}

function correspondentFor(index: CorrespondenceIndex, person: string): Correspondent {
  const existing = index.correspondents.get(person);
  if (existing !== undefined) return existing;
  const created: Correspondent = { identities: new Map(), names: new Map() };
  index.correspondents.set(person, created);
  return created;
}

function usageFor(correspondent: Correspondent, identity: string): Usage {
  const existing = correspondent.identities.get(identity);
  if (existing !== undefined) return existing;
  const created: Usage = { sentCount: 0, lastSent: 0, receivedCount: 0, lastReceived: 0 };
  correspondent.identities.set(identity, created);
  return created;
}

/** Folds one exchange in. `sent` means the user sent it from `identityRow` to `personRow`. */
function record(
  index: CorrespondenceIndex,
  direction: "sent" | "received",
  globalId: number,
  personRow: number,
  identityRow: number,
  date: number,
) {
  const person = index.addresses.get(personRow);
  const identity = index.addresses.get(identityRow);
  if (person === undefined || identity === undefined) return;
  if (index.own.has(person.address) || !index.own.has(identity.address)) return;
  const key = `${globalId}|${personRow}|${identityRow}|${direction}`;
  if (index.seen.has(key)) return;
  index.seen.add(key);
  const correspondent = correspondentFor(index, person.address);
  const usage = usageFor(correspondent, identity.address);
  if (direction === "sent") {
    usage.sentCount += 1;
    usage.lastSent = Math.max(usage.lastSent, date);
  } else {
    usage.receivedCount += 1;
    usage.lastReceived = Math.max(usage.lastReceived, date);
  }
  const name = person.name.trim();
  if (name !== "" && name.toLowerCase() !== person.address) {
    correspondent.names.set(name, (correspondent.names.get(name) ?? 0) + 1);
  }
}

/** Reads every exchange the store holds. About 125 ms on a store of 116,000 messages. */
export function buildCorrespondenceIndex(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  accountAddresses: ReadonlyMap<AccountId, ReadonlyArray<string>>,
): CorrespondenceIndex {
  const own = readOwnAddresses(store, catalog, accountAddresses);
  const addresses = readAddresses(store);
  const ownRowIds: Array<number> = [];
  for (const [rowId, row] of addresses) {
    if (own.has(row.address)) ownRowIds.push(rowId);
  }
  const index: CorrespondenceIndex = {
    own,
    ownRowIds,
    addresses,
    correspondents: new Map(),
    seen: new Set(),
  };
  const ownParameter = idsParameter(ownRowIds);
  for (const [globalId, sender, recipient, date] of rowsAsArrays<ExchangeRow>(
    store,
    SENT_ROWS_SQL,
    ownParameter,
  )) {
    record(index, "sent", globalId, recipient, sender, date ?? 0);
  }
  for (const [globalId, sender, recipient, date] of rowsAsArrays<ExchangeRow>(
    store,
    RECEIVED_ROWS_SQL,
    ownParameter,
  )) {
    record(index, "received", globalId, sender, recipient, date ?? 0);
  }
  return index;
}

/** Folds in messages the watcher reported as added or changed. Copies already counted are skipped. */
export function addChangedMessages(
  store: OpenMailStore,
  index: CorrespondenceIndex,
  rowIds: ReadonlyArray<number>,
) {
  if (rowIds.length === 0) return;
  const rows = rowsAsArrays<
    readonly [
      globalId: number,
      sender: number,
      recipient: number,
      sentAt: number,
      receivedAt: number,
    ]
  >(store, CHANGED_ROWS_SQL, idsParameter(rowIds));
  const referenced = new Set<number>();
  for (const row of rows) {
    referenced.add(row[1]);
    referenced.add(row[2]);
  }
  addMissingAddresses(store, index, referenced);
  for (const [globalId, sender, recipient, sentAt, receivedAt] of rows) {
    const senderAddress = index.addresses.get(sender)?.address;
    if (senderAddress !== undefined && index.own.has(senderAddress)) {
      record(index, "sent", globalId, recipient, sender, sentAt ?? 0);
    } else {
      record(index, "received", globalId, sender, recipient, receivedAt ?? 0);
    }
  }
}

function isoOrNull(seconds: number): string | null {
  return seconds > 0 ? isoFromUnixSeconds(seconds) : null;
}

/** What the index knows about one address, most used identity first. */
export function historyOf(index: CorrespondenceIndex, address: string): CorrespondentHistory {
  const person = address.trim().toLowerCase();
  const correspondent = index.correspondents.get(person);
  if (correspondent === undefined) return { address: person, names: [], identities: [] };
  const identities: Array<IdentityUsage> = [...correspondent.identities].map(
    ([identity, usage]) => ({
      address: identity,
      accountId: index.own.get(identity) ?? null,
      sentCount: usage.sentCount,
      lastSentAt: isoOrNull(usage.lastSent),
      receivedCount: usage.receivedCount,
      lastReceivedAt: isoOrNull(usage.lastReceived),
    }),
  );
  identities.sort(
    (left, right) =>
      right.sentCount * 2 + right.receivedCount - (left.sentCount * 2 + left.receivedCount),
  );
  const names = [...correspondent.names]
    .toSorted((left, right) => right[1] - left[1])
    .map(([name]) => name);
  return { address: person, names, identities };
}
