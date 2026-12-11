// @effect-diagnostics nodeBuiltinImport:off -- Statement parameters are node:sqlite values.
import type { SQLInputValue } from "node:sqlite";

import {
  MAX_CONVERSATION_MEMBERS,
  type AccountId,
  type Address,
  type ConversationPage,
  type ConversationSummary,
  type ListScope,
  type MailboxRole,
  type MessagePage,
  type PlaceRole,
  type ScopeCounts,
  type SearchField,
  type SearchFilters,
} from "@maildust/contracts";

import { headerDisplayText } from "@maildust/shared/encodedWords";
import { isAutomatedAddress } from "@maildust/shared/senderKind";

import { encodedHeaders } from "./encodedHeaders.ts";
import type { CatalogMailbox, MailboxCatalog } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import {
  encodeCursor,
  MEMBER_COLUMNS,
  MEMBER_JOINS,
  numberColumn,
  readableName,
  textColumn,
  summaryColumns,
  SUMMARY_JOINS,
  toMember,
  toSummary,
  type SqlRow,
} from "./messageRows.ts";
import { repairKey } from "./storedNames.ts";

/**
 * Below this many candidate rows a query reads them all and sorts; above it, walking a date index
 * newest first reaches a page sooner. Walking costs about page size × total ÷ matches rows.
 */
const CANDIDATE_LIMIT = 3_000;
const DATE_WALK_INDEX = "messages_deleted_date_received_index";
const MAILBOX_DATE_WALK_INDEX = "messages_mailbox_date_received_index";
const HIDDEN_FROM_FLAGGED = new Set<MailboxRole>(["trash", "junk", "drafts"]);
const HIDDEN_FROM_UNREAD = new Set<MailboxRole>(["trash", "junk", "sent", "drafts"]);

/** The counts the store itself knows; the inbox and snooze counts are added above it. */
export type StoreScopeCounts = Pick<ScopeCounts, "flagged" | "unread">;

export interface PageRequest {
  readonly after: { readonly receivedAt: number; readonly rowId: number } | null;
  readonly limit: number;
}

interface Filter {
  readonly sql: string;
  readonly params: ReadonlyArray<SQLInputValue>;
}

interface Plan {
  readonly filters: ReadonlyArray<Filter>;
  readonly walkIndex: string;
  /** Rows that might match, as SQL selecting `id`, when the scope is likely small. */
  readonly candidates: ReadonlyArray<Filter>;
  /** Filters candidate rows must still pass when `candidates` guarantees the rest of `filters`; all of `filters` when absent. */
  readonly candidateFilters?: ReadonlyArray<Filter>;
}

function idList(mailboxes: ReadonlyArray<CatalogMailbox>): string {
  return mailboxes.map((mailbox) => mailbox.rowId).join(", ");
}

function visibleStorage(catalog: MailboxCatalog) {
  return catalog.mailboxes.filter((mailbox) => mailbox.visible && mailbox.sourceRowId === null);
}

/** Every visible mailbox but the trash, where mail is looked for outside a trash view. */
function storageOutsideTrash(catalog: MailboxCatalog) {
  return visibleStorage(catalog).filter((mailbox) => mailbox.role !== "trash");
}

function sumOf(mailboxes: ReadonlyArray<CatalogMailbox>, count: "totalCount" | "unreadCount") {
  return mailboxes.reduce((total, mailbox) => total + mailbox[count], 0);
}

function eligibleMailboxes(
  catalog: MailboxCatalog,
  accountId: string | undefined,
  hidden: ReadonlySet<MailboxRole>,
) {
  return visibleStorage(catalog).filter(
    (mailbox) =>
      !hidden.has(mailbox.role) && (accountId === undefined || mailbox.accountId === accountId),
  );
}

/**
 * Every visible mailbox with one role, in one account or all of them. A Gmail Inbox or Sent is a
 * label over All Mail, so its messages are found through `labels`.
 */
function placePlan(
  catalog: MailboxCatalog,
  role: PlaceRole,
  accountId: AccountId | undefined,
): Plan {
  const places = catalog.mailboxes.filter(
    (mailbox) =>
      mailbox.visible &&
      mailbox.role === role &&
      (accountId === undefined || mailbox.accountId === accountId),
  );
  const storage = places.filter((mailbox) => mailbox.sourceRowId === null);
  const labels = places.filter((mailbox) => mailbox.sourceRowId !== null);
  const onlyStorage = storage[0];
  if (labels.length === 0 && storage.length === 1 && onlyStorage !== undefined) {
    return {
      filters: [{ sql: "m.mailbox = ?", params: [onlyStorage.rowId] }],
      walkIndex: MAILBOX_DATE_WALK_INDEX,
      candidates: [],
    };
  }
  const isSmall = sumOf(places, "totalCount") <= CANDIDATE_LIMIT;
  return {
    filters: [
      {
        sql: `(m.mailbox IN (${idList(storage)}) OR EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id IN (${idList(labels)})))`,
        params: [],
      },
    ],
    walkIndex: DATE_WALK_INDEX,
    candidateFilters: [],
    candidates: isSmall
      ? [
          {
            sql: `SELECT ROWID AS id FROM messages WHERE mailbox IN (${idList(storage)}) UNION ALL SELECT message_id AS id FROM labels WHERE mailbox_id IN (${idList(labels)})`,
            params: [],
          },
        ]
      : [],
  };
}

function scopePlan(catalog: MailboxCatalog, scope: ListScope | undefined): Plan {
  if (scope === undefined) {
    return {
      filters: [{ sql: `m.mailbox IN (${idList(storageOutsideTrash(catalog))})`, params: [] }],
      walkIndex: DATE_WALK_INDEX,
      candidates: [],
    };
  }
  switch (scope._tag) {
    case "unifiedInbox":
      return placePlan(catalog, "inbox", undefined);
    case "snoozed":
      return placePlan(catalog, "inbox", scope.accountId);
    case "place": {
      const plan = placePlan(catalog, scope.role, scope.accountId);
      const sentOnly = scope.role === "archive" ? sentLabelled(catalog, scope.accountId) : null;
      if (sentOnly === null) return plan;
      return withFilters(plan, [sentOnly]);
    }
    case "mailbox": {
      const mailbox = catalog.byRowId.get(Number(scope.mailboxId));
      if (mailbox === undefined)
        return { filters: [{ sql: "0", params: [] }], walkIndex: DATE_WALK_INDEX, candidates: [] };
      if (mailbox.sourceRowId === null) {
        return {
          filters: [{ sql: "m.mailbox = ?", params: [mailbox.rowId] }],
          walkIndex: MAILBOX_DATE_WALK_INDEX,
          candidates: [],
        };
      }
      return {
        filters: [
          {
            sql: "EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id = ?)",
            params: [mailbox.rowId],
          },
        ],
        walkIndex: DATE_WALK_INDEX,
        candidateFilters: [],
        candidates:
          mailbox.totalCount <= CANDIDATE_LIMIT
            ? [
                {
                  sql: "SELECT message_id AS id FROM labels WHERE mailbox_id = ?",
                  params: [mailbox.rowId],
                },
              ]
            : [],
      };
    }
    case "flagged": {
      const eligible = eligibleMailboxes(catalog, scope.accountId, HIDDEN_FROM_FLAGGED);
      return {
        filters: [{ sql: `m.flagged = 1 AND m.mailbox IN (${idList(eligible)})`, params: [] }],
        walkIndex: DATE_WALK_INDEX,
        candidateFilters: [{ sql: `m.mailbox IN (${idList(eligible)})`, params: [] }],
        candidates: [
          {
            sql: "SELECT ROWID AS id FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1",
            params: [],
          },
        ],
      };
    }
    case "unread": {
      const eligible = eligibleMailboxes(catalog, scope.accountId, HIDDEN_FROM_UNREAD);
      const isSmall = sumOf(eligible, "unreadCount") <= CANDIDATE_LIMIT;
      return {
        filters: [{ sql: `m.read = 0 AND m.mailbox IN (${idList(eligible)})`, params: [] }],
        walkIndex: DATE_WALK_INDEX,
        candidateFilters: [],
        candidates: isSmall
          ? [
              {
                sql: `SELECT ROWID AS id FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index WHERE read = 0 AND deleted = 0 AND mailbox IN (${idList(eligible)})`,
                params: [],
              },
            ]
          : [],
      };
    }
  }
}

function keysetFilter(page: PageRequest): ReadonlyArray<Filter> {
  if (page.after === null) return [];
  return [
    {
      sql: "(m.date_received, m.ROWID) < (?, ?)",
      params: [page.after.receivedAt, page.after.rowId],
    },
  ];
}

function joinFilters(filters: ReadonlyArray<Filter>): Filter {
  return {
    sql: filters.map((filter) => filter.sql).join(" AND "),
    params: filters.flatMap((filter) => filter.params),
  };
}

function unionOf(candidates: ReadonlyArray<Filter>): Filter {
  return {
    sql: candidates.map((candidate) => candidate.sql).join(" UNION ALL "),
    params: candidates.flatMap((candidate) => candidate.params),
  };
}

function countUpTo(store: OpenMailStore, candidates: Filter, limit: number): number {
  const row = store
    .statement(`SELECT count(*) AS n FROM (SELECT id FROM (${candidates.sql}) LIMIT ${limit})`)
    .get(...candidates.params);
  return row === undefined ? 0 : numberColumn(row, "n");
}

function withFilters(plan: Plan, added: ReadonlyArray<Filter>): Plan {
  const filters = [...plan.filters, ...added];
  if (plan.candidateFilters === undefined) return { ...plan, filters };
  return { ...plan, filters, candidateFilters: [...plan.candidateFilters, ...added] };
}

const WALK_COLUMNS =
  "m.ROWID AS rowId, m.conversation_id AS conversationId, m.date_received AS receivedAt";

function walkQuery(store: OpenMailStore, plan: Plan, page: PageRequest): Filter {
  const notDeleted = { sql: "m.deleted = 0", params: [] };
  const fetchLimit = page.limit + 1;
  if (plan.candidates.length > 0) {
    const candidates = unionOf(plan.candidates);
    if (countUpTo(store, candidates, CANDIDATE_LIMIT + 1) <= CANDIDATE_LIMIT) {
      const where = joinFilters([
        notDeleted,
        ...(plan.candidateFilters ?? plan.filters),
        ...keysetFilter(page),
      ]);
      return {
        sql: `SELECT ${WALK_COLUMNS}
          FROM (SELECT DISTINCT id FROM (${candidates.sql})) c
          CROSS JOIN messages m ON m.ROWID = c.id
          WHERE ${where.sql}
          ORDER BY +m.date_received DESC, m.ROWID DESC
          LIMIT ?`,
        params: [...candidates.params, ...where.params, fetchLimit],
      };
    }
  }
  const where = joinFilters([notDeleted, ...plan.filters, ...keysetFilter(page)]);
  return {
    sql: `SELECT ${WALK_COLUMNS}
      FROM messages m INDEXED BY ${plan.walkIndex}
      WHERE ${where.sql}
      ORDER BY m.date_received DESC, m.ROWID DESC
      LIMIT ?`,
    params: [...where.params, fetchLimit],
  };
}

function readWalkRows(store: OpenMailStore, plan: Plan, page: PageRequest) {
  const walk = walkQuery(store, plan, page);
  return store.statement(walk.sql).all(...walk.params);
}

function readRows(store: OpenMailStore, plan: Plan, page: PageRequest) {
  const walk = walkQuery(store, plan, page);
  const sql = `SELECT ${summaryColumns(store.hasListIdHash)}
    FROM (${walk.sql}) page
    CROSS JOIN messages m ON m.ROWID = page.rowId
    ${SUMMARY_JOINS}
    ORDER BY page.receivedAt DESC, page.rowId DESC`;
  return store.statement(sql).all(...walk.params);
}

function toPage(
  rows: ReadonlyArray<SqlRow>,
  catalog: MailboxCatalog,
  page: PageRequest,
): MessagePage {
  const visibleRows = rows.slice(0, page.limit);
  const last = visibleRows.at(-1);
  const hasMore = rows.length > page.limit && last !== undefined;
  return {
    messages: visibleRows.map((row) => toSummary(row, catalog)),
    nextCursor: hasMore
      ? encodeCursor(numberColumn(last, "receivedAt"), numberColumn(last, "rowId"))
      : null,
  };
}

/** The Flagged and Unread lists' sizes, counted with the same filters those lists use. */
export function scopeCounts(store: OpenMailStore, catalog: MailboxCatalog): StoreScopeCounts {
  const forFlagged = idList(eligibleMailboxes(catalog, undefined, HIDDEN_FROM_FLAGGED));
  const forUnread = idList(eligibleMailboxes(catalog, undefined, HIDDEN_FROM_UNREAD));
  if (forFlagged === "") return { flagged: 0, unread: 0 };
  const flagged = store
    .statement(
      `SELECT count(*) AS n FROM messages INDEXED BY messages_flagged_index
       WHERE flagged = 1 AND deleted = 0 AND mailbox IN (${forFlagged})`,
    )
    .get();
  const unread = store
    .statement(
      `SELECT count(*) AS n FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
       WHERE read = 0 AND deleted = 0 AND mailbox IN (${forUnread})`,
    )
    .get();
  return {
    flagged: flagged === undefined ? 0 : numberColumn(flagged, "n"),
    unread: unread === undefined ? 0 : numberColumn(unread, "n"),
  };
}

export interface UnreadConversation {
  readonly conversation: number;
  readonly accountId: AccountId;
}

function unreadByAccount(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  sources: ReadonlyArray<string>,
  params: ReadonlyArray<SQLInputValue>,
): ReadonlyArray<UnreadConversation> {
  if (sources.length === 0) return [];
  const found = new Map<string, UnreadConversation>();
  const rows = store
    .statement(`SELECT DISTINCT conversation, mailbox FROM (${sources.join(" UNION ALL ")})`)
    .all(...params);
  for (const row of rows) {
    const mailbox = catalog.byRowId.get(numberColumn(row, "mailbox"));
    if (mailbox === undefined) continue;
    const conversation = numberColumn(row, "conversation");
    found.set(`${conversation} ${mailbox.accountId}`, {
      conversation,
      accountId: mailbox.accountId,
    });
  }
  return [...found.values()];
}

/** Conversations with an unread message in an inbox, once per account whose inbox holds one. */
export function inboxUnread(
  store: OpenMailStore,
  catalog: MailboxCatalog,
): ReadonlyArray<UnreadConversation> {
  const { storage, labels } = inboxSources(catalog);
  const sources: Array<string> = [];
  if (storage !== "") {
    sources.push(
      `SELECT conversation_id AS conversation, mailbox FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
       WHERE read = 0 AND deleted = 0 AND mailbox IN (${storage})`,
    );
  }
  if (labels !== "") {
    sources.push(
      `SELECT m.conversation_id AS conversation, m.mailbox AS mailbox FROM labels l JOIN messages m ON m.ROWID = l.message_id
       WHERE l.mailbox_id IN (${labels}) AND m.read = 0 AND m.deleted = 0`,
    );
  }
  return unreadByAccount(store, catalog, sources, []);
}

function inboxSources(catalog: MailboxCatalog, accountId?: AccountId) {
  const inboxes = catalog.mailboxes.filter(
    (mailbox) =>
      mailbox.visible &&
      mailbox.role === "inbox" &&
      (accountId === undefined || mailbox.accountId === accountId),
  );
  return {
    storage: idList(inboxes.filter((mailbox) => mailbox.sourceRowId === null)),
    labels: idList(inboxes.filter((mailbox) => mailbox.sourceRowId !== null)),
  };
}

function conversationIds(
  store: OpenMailStore,
  sources: ReadonlyArray<string>,
  params: ReadonlyArray<SQLInputValue>,
): ReadonlyArray<number> {
  if (sources.length === 0) return [];
  return store
    .statement(`SELECT DISTINCT conversation FROM (${sources.join(" UNION ALL ")})`)
    .all(...params)
    .map((row) => numberColumn(row, "conversation"));
}

/**
 * The conversations with a message in an inbox that arrived at or after `since`, in Mail's unix
 * seconds: walked from the date indexes, so only that stretch of mail is read.
 */
export function inboxConversationIdsSince(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  since: number,
  accountId?: AccountId,
): ReadonlyArray<number> {
  const { storage, labels } = inboxSources(catalog, accountId);
  const sources: Array<string> = [];
  const params: Array<SQLInputValue> = [];
  if (storage !== "") {
    sources.push(
      `SELECT conversation_id AS conversation FROM messages INDEXED BY ${MAILBOX_DATE_WALK_INDEX}
       WHERE mailbox IN (${storage}) AND date_received >= ? AND deleted = 0`,
    );
    params.push(since);
  }
  if (labels !== "") {
    sources.push(
      `SELECT m.conversation_id AS conversation FROM messages m INDEXED BY ${DATE_WALK_INDEX}
       WHERE m.deleted = 0 AND m.date_received >= ?
         AND EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id IN (${labels}))`,
    );
    params.push(since);
  }
  return conversationIds(store, sources, params);
}

/**
 * Which of these conversations have an unread message in an inbox, once per account whose inbox
 * holds one, read through the conversation index.
 */
export function inboxUnreadAmong(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  conversationIdsToCheck: ReadonlyArray<number>,
): ReadonlyArray<UnreadConversation> {
  if (conversationIdsToCheck.length === 0) return [];
  const { storage, labels } = inboxSources(catalog);
  const ids = JSON.stringify(conversationIdsToCheck);
  const sources: Array<string> = [];
  const params: Array<SQLInputValue> = [];
  if (storage !== "") {
    sources.push(
      `SELECT conversation_id AS conversation, mailbox FROM messages
       WHERE conversation_id IN (SELECT value FROM json_each(?)) AND mailbox IN (${storage}) AND read = 0 AND deleted = 0`,
    );
    params.push(ids);
  }
  if (labels !== "") {
    sources.push(
      `SELECT m.conversation_id AS conversation, m.mailbox AS mailbox FROM messages m INDEXED BY messages_conversation_id_index
       WHERE m.conversation_id IN (SELECT value FROM json_each(?)) AND m.read = 0 AND m.deleted = 0
         AND EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id IN (${labels}))`,
    );
    params.push(ids);
  }
  return unreadByAccount(store, catalog, sources, params);
}

export function listPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  scope: ListScope,
  page: PageRequest,
): MessagePage {
  return toPage(readRows(store, scopePlan(catalog, scope), page), catalog, page);
}

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/** Each word of the query as a prefix term, all required, so partial words still match. */
export function bodyMatchQuery(query: string): string | null {
  const words = query.match(/[\p{L}\p{N}]+/gu);
  if (words === null) return null;
  return words.map((word) => `"${word}"*`).join(" ");
}

function idsOf(rows: ReadonlyArray<SqlRow>): Array<number> {
  return rows.map((row) => numberColumn(row, "id"));
}

/**
 * Subjects that match the query as Mail stored them or as the list shows them: a subject Mail
 * left encoded matches by its decoded text.
 */
function matchingSubjectIds(store: OpenMailStore, query: string): ReadonlyArray<number> {
  const stored = idsOf(
    store
      .statement("SELECT ROWID AS id FROM subjects WHERE subject LIKE ? ESCAPE '\\'")
      .all(likePattern(query)),
  );
  const needle = query.toLocaleLowerCase();
  const decoded: Array<number> = [];
  for (const [id, shown] of encodedHeaders(store).subjects) {
    if (shown.includes(needle)) decoded.push(id);
  }
  return [...new Set([...stored, ...decoded])];
}

/**
 * Addresses whose address or name matches the query, the name as Mail stored it or as the list
 * shows it: decoded, or repaired when Mail half decoded it.
 */
function matchingSenderIds(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  query: string,
): ReadonlyArray<number> {
  const stored = idsOf(
    store
      .statement(
        "SELECT ROWID AS id FROM addresses WHERE address LIKE ?1 ESCAPE '\\' OR comment LIKE ?1 ESCAPE '\\'",
      )
      .all(likePattern(query)),
  );
  const needle = query.toLocaleLowerCase();
  const decoded: Array<number> = [];
  for (const [id, name] of encodedHeaders(store).names) {
    const repaired = catalog.nameRepairs.get(repairKey(name.address, name.stored));
    const shown = repaired === undefined ? name.shown : headerDisplayText(repaired);
    if (shown.toLocaleLowerCase().includes(needle)) decoded.push(id);
  }
  return [...new Set([...stored, ...decoded])];
}

interface AutomatedSendersCache {
  lastRowId: number;
  readonly ids: Array<number>;
}

const automatedSendersByStore = new WeakMap<OpenMailStore, AutomatedSendersCache>();

function automatedSenderIds(store: OpenMailStore): ReadonlyArray<number> {
  const known = automatedSendersByStore.get(store) ?? { lastRowId: 0, ids: [] };
  automatedSendersByStore.set(store, known);
  const rows = store
    .statement("SELECT ROWID AS id, address FROM addresses WHERE ROWID > ? ORDER BY ROWID")
    .all(known.lastRowId);
  for (const row of rows) {
    const id = numberColumn(row, "id");
    known.lastRowId = id;
    const address = textColumn(row, "address");
    if (address !== null && isAutomatedAddress(address)) known.ids.push(id);
  }
  return known.ids;
}

/** Filters that narrow a search in the store; each one given must hold. */
function narrowingFilters(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  filters: SearchFilters | undefined,
): ReadonlyArray<Filter> {
  if (filters === undefined) return [];
  const narrowing: Array<Filter> = [];
  const senders = filters.senders ?? [];
  if (senders.length > 0) {
    narrowing.push({
      sql: "m.sender IN (SELECT ROWID FROM addresses WHERE LOWER(address) IN (SELECT value FROM json_each(?)))",
      params: [JSON.stringify(senders.map((sender) => sender.toLowerCase()))],
    });
  }
  if (filters.accountId !== undefined) {
    const accountId = filters.accountId;
    const own = visibleStorage(catalog).filter((mailbox) => mailbox.accountId === accountId);
    narrowing.push({ sql: `m.mailbox IN (${idList(own)})`, params: [] });
  }
  if (filters.unread === true) narrowing.push({ sql: "m.read = 0", params: [] });
  if (filters.automated === true) {
    const autoIds = automatedSenderIds(store);
    if (store.hasListIdHash && autoIds.length > 0) {
      narrowing.push({
        sql: "(COALESCE(m.list_id_hash, 0) != 0 OR m.sender IN (SELECT value FROM json_each(?)))",
        params: [JSON.stringify(autoIds)],
      });
    } else if (store.hasListIdHash) {
      narrowing.push({ sql: "COALESCE(m.list_id_hash, 0) != 0", params: [] });
    } else if (autoIds.length > 0) {
      narrowing.push({
        sql: "m.sender IN (SELECT value FROM json_each(?))",
        params: [JSON.stringify(autoIds)],
      });
    } else {
      narrowing.push({ sql: "0", params: [] });
    }
  } else if (filters.automated === false) {
    if (store.hasListIdHash) {
      narrowing.push({ sql: "COALESCE(m.list_id_hash, 0) = 0", params: [] });
    }
    const autoIds = automatedSenderIds(store);
    if (autoIds.length > 0) {
      narrowing.push({
        sql: "(m.sender IS NULL OR m.sender NOT IN (SELECT value FROM json_each(?)))",
        params: [JSON.stringify(autoIds)],
      });
    }
  }
  if (filters.receivedAfter !== undefined) {
    narrowing.push({
      sql: "m.date_received >= ?",
      params: [Math.ceil(Date.parse(filters.receivedAfter) / 1000)],
    });
  }
  if (filters.receivedBefore !== undefined) {
    narrowing.push({
      sql: "m.date_received < ?",
      params: [Math.ceil(Date.parse(filters.receivedBefore) / 1000)],
    });
  }
  if (filters.hasAttachment === true) {
    narrowing.push({
      sql: "EXISTS (SELECT 1 FROM attachments att WHERE att.message = m.ROWID)",
      params: [],
    });
  }
  return narrowing;
}

interface SearchRequest {
  readonly query: string;
  readonly fields: ReadonlyArray<SearchField>;
  readonly scope: ListScope | undefined;
  readonly filters?: SearchFilters | undefined;
  /** Only these messages, when given. */
  readonly messageIds?: ReadonlyArray<number> | undefined;
}

function withinMessages(messageIds: ReadonlyArray<number> | undefined): Filter | null {
  if (messageIds === undefined) return null;
  return {
    sql: "m.ROWID IN (SELECT value FROM json_each(?))",
    params: [JSON.stringify(messageIds)],
  };
}

function searchPlan(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  input: SearchRequest,
): Plan | null {
  const scope = scopePlan(catalog, input.scope);
  const within = withinMessages(input.messageIds);
  if (input.query.trim() === "") {
    const filters = [...scope.filters, ...narrowingFilters(store, catalog, input.filters)];
    if (within !== null) {
      return {
        filters: [...filters, within],
        walkIndex: scope.walkIndex,
        candidates: [{ sql: "SELECT value AS id FROM json_each(?)", params: within.params }],
      };
    }
    return { filters, walkIndex: scope.walkIndex, candidates: scope.candidates };
  }
  const matchers: Array<Filter> = [];
  const candidates: Array<Filter> = [];
  if (input.fields.includes("subject")) {
    const matching = matchingSubjectIds(store, input.query);
    const subjectIds = JSON.stringify(matching);
    if (matching.length > 0) {
      matchers.push({ sql: "m.subject IN (SELECT value FROM json_each(?))", params: [subjectIds] });
      candidates.push({
        sql: "SELECT ROWID AS id FROM messages WHERE subject IN (SELECT value FROM json_each(?))",
        params: [subjectIds],
      });
    }
  }
  if (input.fields.includes("sender")) {
    const matching = matchingSenderIds(store, catalog, input.query);
    const senderIds = JSON.stringify(matching);
    if (matching.length > 0) {
      matchers.push({ sql: "m.sender IN (SELECT value FROM json_each(?))", params: [senderIds] });
      candidates.push({
        sql: "SELECT ROWID AS id FROM messages WHERE sender IN (SELECT value FROM json_each(?))",
        params: [senderIds],
      });
    }
  }
  const bodyQuery = input.fields.includes("body") ? bodyMatchQuery(input.query) : null;
  if (bodyQuery !== null) {
    matchers.push({
      sql: "m.global_message_id IN (SELECT rowid FROM search.bodies WHERE bodies MATCH ?)",
      params: [bodyQuery],
    });
    candidates.push({
      sql: "SELECT mm.ROWID AS id FROM search.bodies JOIN messages mm INDEXED BY messages_global_message_id_mailbox_index ON mm.global_message_id = bodies.rowid WHERE bodies MATCH ?",
      params: [bodyQuery],
    });
  }
  if (matchers.length === 0) return null;
  const matcher: Filter = {
    sql: `(${matchers.map((filter) => filter.sql).join(" OR ")})`,
    params: matchers.flatMap((filter) => filter.params),
  };
  const filters = [...scope.filters, matcher, ...narrowingFilters(store, catalog, input.filters)];
  if (within !== null) {
    const shownMessages = { sql: "SELECT value AS id FROM json_each(?)", params: within.params };
    return {
      filters: [...filters, within],
      walkIndex: scope.walkIndex,
      candidates: [shownMessages],
    };
  }
  const searchCandidates = unionOf(candidates);
  const searchIsSmall = countUpTo(store, searchCandidates, CANDIDATE_LIMIT + 1) <= CANDIDATE_LIMIT;
  return {
    filters,
    walkIndex: scope.walkIndex,
    candidates: searchIsSmall ? candidates : scope.candidates,
  };
}

/**
 * Which of a conversation's messages a list row counts. A search counts only matching messages;
 * the match is checked here, against ids read once per page, because running the full-text
 * match again for every conversation would cost far more than the page itself.
 */
interface MemberSelection {
  readonly filters: ReadonlyArray<Filter>;
  readonly matches: (row: SqlRow) => boolean;
}

function idSet(store: OpenMailStore, sql: string, params: ReadonlyArray<SQLInputValue>) {
  return new Set(
    store
      .statement(sql)
      .all(...params)
      .map((row) => numberColumn(row, "id")),
  );
}

function searchMembers(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  input: SearchRequest,
): MemberSelection {
  const within = withinMessages(input.messageIds);
  const filters = [
    ...scopePlan(catalog, input.scope).filters,
    ...narrowingFilters(store, catalog, input.filters),
    ...(within === null ? [] : [within]),
  ];
  if (input.query.trim() === "") {
    return { filters, matches: () => true };
  }
  const empty = new Set<number>();
  const subjectIds = input.fields.includes("subject")
    ? new Set(matchingSubjectIds(store, input.query))
    : empty;
  const senderIds = input.fields.includes("sender")
    ? new Set(matchingSenderIds(store, catalog, input.query))
    : empty;
  const bodyQuery = input.fields.includes("body") ? bodyMatchQuery(input.query) : null;
  const bodyIds =
    bodyQuery === null
      ? empty
      : idSet(store, "SELECT rowid AS id FROM search.bodies WHERE bodies MATCH ?", [bodyQuery]);
  return {
    filters,
    matches: (row) =>
      subjectIds.has(numberColumn(row, "subjectRowId")) ||
      senderIds.has(numberColumn(row, "senderRowId")) ||
      bodyIds.has(numberColumn(row, "globalId")),
  };
}

export function searchPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  input: SearchRequest,
  page: PageRequest,
): MessagePage {
  const plan = searchPlan(store, catalog, input);
  if (plan === null) return { messages: [], nextCursor: null };
  return toPage(readRows(store, plan, page), catalog, page);
}

const MAX_PARTICIPANTS = 4;
const WALK_BATCH = 200;

function membersByConversation(
  store: OpenMailStore,
  selection: MemberSelection,
  conversationIds: ReadonlyArray<number>,
) {
  const members = new Map<number, Array<SqlRow>>();
  if (conversationIds.length === 0) return members;
  for (const conversationId of conversationIds) members.set(conversationId, []);
  const where = joinFilters([
    {
      sql: "m.conversation_id IN (SELECT value FROM json_each(?)) AND m.deleted = 0",
      params: [JSON.stringify(conversationIds)],
    },
    ...selection.filters,
  ]);
  const sql = `SELECT m.conversation_id AS conversationId, ${MEMBER_COLUMNS}
    FROM messages m INDEXED BY messages_conversation_id_index
    ${MEMBER_JOINS}
    WHERE ${where.sql}
    ORDER BY m.date_received DESC, m.ROWID DESC`;
  for (const row of store.statement(sql).all(...where.params)) {
    if (!selection.matches(row)) continue;
    members.get(numberColumn(row, "conversationId"))?.push(row);
  }
  return members;
}

function rowsByIds(store: OpenMailStore, rowIds: ReadonlyArray<number>) {
  const rows = new Map<number, SqlRow>();
  if (rowIds.length === 0) return rows;
  const found = store
    .statement(
      `SELECT ${summaryColumns(store.hasListIdHash)} FROM messages m ${SUMMARY_JOINS} WHERE m.ROWID IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(rowIds));
  for (const row of found) rows.set(numberColumn(row, "rowId"), row);
  return rows;
}

function distinctSenders(senders: ReadonlyArray<Address>): ReadonlyArray<Address> {
  const seen = new Set<string>();
  const distinct: Array<Address> = [];
  for (const sender of senders) {
    const id = sender.address.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    distinct.push(sender);
    if (distinct.length === MAX_PARTICIPANTS) break;
  }
  return distinct;
}

function toConversation(
  latestRow: SqlRow,
  memberRows: ReadonlyArray<SqlRow>,
  catalog: MailboxCatalog,
): ConversationSummary {
  const latest = toSummary(latestRow, catalog);
  const members = memberRows.map((row) => toMember(row, catalog));
  return {
    conversationId: latest.conversationId,
    latest,
    messageCount: members.length,
    unreadCount: members.filter((entry) => !entry.member.isRead).length,
    isFlagged: members.some((entry) => entry.member.isFlagged),
    hasAttachments: members.some((entry) => entry.hasAttachments),
    participants: distinctSenders(members.map((entry) => entry.from)),
    members: members.slice(0, MAX_CONVERSATION_MEMBERS).map((entry) => entry.member),
  };
}

interface WalkedConversation {
  readonly rowId: number;
  readonly receivedAt: number;
  readonly memberRows: ReadonlyArray<SqlRow>;
}

function unseenConversationIds(
  rows: ReadonlyArray<SqlRow>,
  seen: ReadonlySet<number>,
  limit: number,
): ReadonlyArray<number> {
  const upcoming = new Set<number>();
  for (const row of rows) {
    if (upcoming.size === limit) break;
    const conversationId = numberColumn(row, "conversationId");
    if (!seen.has(conversationId)) upcoming.add(conversationId);
  }
  return [...upcoming];
}

/**
 * One row per conversation, newest first. It walks the scope's messages newest first and keeps a
 * message only when it is the newest of its conversation inside the scope; the cursor is that
 * message's place, so the next page starts below it. Each conversation's other messages are read
 * through the conversation index, a batch of conversations per query, and the shown rows' details
 * in one query at the end.
 */
function conversationPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  plan: Plan,
  selection: MemberSelection,
  page: PageRequest,
  unreadOnly = false,
): ConversationPage {
  const seen = new Set<number>();
  const members = new Map<number, ReadonlyArray<SqlRow>>();
  const picked: Array<WalkedConversation> = [];
  let after = page.after;
  let exhausted = false;
  while (!exhausted && picked.length <= page.limit) {
    const rows = readWalkRows(store, plan, { after, limit: WALK_BATCH });
    exhausted = rows.length <= WALK_BATCH;
    for (const [index, row] of rows.entries()) {
      const rowId = numberColumn(row, "rowId");
      const receivedAt = numberColumn(row, "receivedAt");
      after = { receivedAt, rowId };
      const conversationId = numberColumn(row, "conversationId");
      if (seen.has(conversationId)) continue;
      if (!members.has(conversationId)) {
        const wanted = page.limit + 1 - picked.length;
        const upcoming = unseenConversationIds(rows.slice(index), seen, wanted);
        for (const [id, memberRows] of membersByConversation(store, selection, upcoming)) {
          members.set(id, memberRows);
        }
      }
      seen.add(conversationId);
      const memberRows = members.get(conversationId) ?? [];
      const newest = memberRows[0];
      if (newest !== undefined && numberColumn(newest, "rowId") !== rowId) continue;
      if (unreadOnly && !memberRows.some((member) => numberColumn(member, "isRead") === 0)) {
        continue;
      }
      picked.push({ rowId, receivedAt, memberRows });
      if (picked.length > page.limit) break;
    }
  }
  const shown = picked.slice(0, page.limit);
  const last = shown.at(-1);
  const hasMore = picked.length > page.limit && last !== undefined;
  const summaries = rowsByIds(
    store,
    shown.map((entry) => entry.rowId),
  );
  return {
    conversations: shown.flatMap((entry) => {
      const summaryRow = summaries.get(entry.rowId);
      if (summaryRow === undefined) return [];
      return [toConversation(summaryRow, entry.memberRows, catalog)];
    }),
    nextCursor: hasMore ? encodeCursor(last.receivedAt, last.rowId) : null,
  };
}

const RECIPIENTS_SQL = `SELECT r.message AS message, a.address AS address, a.comment AS name
  FROM recipients r JOIN addresses a ON a.ROWID = r.address
  WHERE r.message IN (SELECT value FROM json_each(?)) AND r.type = 0
  ORDER BY r.message, r.position`;

/** Whether a list shows mail the user wrote, where a row names its recipients. */
function showsOwnMail(catalog: MailboxCatalog, scope: ListScope): boolean {
  if (scope._tag === "place") return scope.role === "sent" || scope.role === "drafts";
  if (scope._tag !== "mailbox") return false;
  const mailbox = catalog.mailboxes.find((candidate) => candidate.id === scope.mailboxId);
  return mailbox?.role === "sent" || mailbox?.role === "drafts";
}

function recipientsByMessage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  messageRowIds: ReadonlyArray<number>,
) {
  const recipients = new Map<number, Array<Address>>();
  if (messageRowIds.length === 0) return recipients;
  const readCount = new Map<number, number>();
  for (const row of store.statement(RECIPIENTS_SQL).all(JSON.stringify(messageRowIds))) {
    const message = numberColumn(row, "message");
    const read = readCount.get(message) ?? 0;
    if (read === MAX_PARTICIPANTS) continue;
    readCount.set(message, read + 1);
    const address = textColumn(row, "address");
    if (address === null || address === "") continue;
    const name = readableName(address, textColumn(row, "name"), catalog.nameRepairs);
    const addresses = recipients.get(message) ?? [];
    addresses.push({ address, name });
    recipients.set(message, addresses);
  }
  return recipients;
}

/**
 * Where Maildust's inbox starts, in Mail's own unix seconds. `receivedSince` keeps only
 * conversations whose newest message in the scope arrived at or after it; `settledBefore` adds
 * the inboxes' older messages to an archive place, where they count as settled.
 */
export interface ListOptions {
  readonly receivedSince?: number;
  readonly receivedBefore?: number;
  readonly unreadOnly?: boolean;
  readonly settledBefore?: number;
  /** Conversations an archive place leaves out because the inbox or Snoozed shows them. */
  readonly settledExcluding?: ReadonlyArray<number>;
  /** Whether an archive place leaves out every conversation with mail in an inbox. */
  readonly settledWithoutInbox?: boolean;
}

function placeMailboxes(
  catalog: MailboxCatalog,
  role: PlaceRole,
  accountId: AccountId | undefined,
) {
  const places = catalog.mailboxes.filter(
    (mailbox) =>
      mailbox.visible &&
      mailbox.role === role &&
      (accountId === undefined || mailbox.accountId === accountId),
  );
  return {
    storage: idList(places.filter((mailbox) => mailbox.sourceRowId === null)),
    labels: idList(places.filter((mailbox) => mailbox.sourceRowId !== null)),
  };
}

/**
 * Leaves out Gmail's sent mail, which sits in All Mail with a Sent label: a message the owner sent
 * is not archived. Null when no account has a Sent label.
 */
function sentLabelled(catalog: MailboxCatalog, accountId: AccountId | undefined): Filter | null {
  const { labels } = placeMailboxes(catalog, "sent", accountId);
  if (labels === "") return null;
  return {
    sql: `NOT EXISTS (SELECT 1 FROM labels s WHERE s.message_id = m.ROWID AND +s.mailbox_id IN (${labels}))`,
    params: [],
  };
}

/**
 * An archive place with the inboxes' messages from before a time added to it, leaving out the
 * conversations the inbox or Snoozed shows, so each conversation is in exactly one of them. The
 * archive's messages and the inboxes' older ones are candidates read through their own mailboxes,
 * so a small account pages its own mail instead of walking every account's.
 */
function settledPlan(
  catalog: MailboxCatalog,
  accountId: AccountId | undefined,
  before: number,
): Plan {
  const archive = placeMailboxes(catalog, "archive", accountId);
  const inbox = placeMailboxes(catalog, "inbox", accountId);
  const notSent = sentLabelled(catalog, accountId)?.sql ?? "1";
  const filters: Array<Filter> = [
    {
      sql: `((m.mailbox IN (${archive.storage}) AND ${notSent})
        OR EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id IN (${archive.labels}))
        OR (m.date_received < ? AND (m.mailbox IN (${inbox.storage})
          OR EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND +l.mailbox_id IN (${inbox.labels})))))`,
      params: [before],
    },
  ];
  return {
    filters,
    walkIndex: DATE_WALK_INDEX,
    candidates: [
      {
        sql: `SELECT ROWID AS id FROM messages WHERE mailbox IN (${archive.storage})
          UNION ALL SELECT message_id AS id FROM labels WHERE mailbox_id IN (${archive.labels})
          UNION ALL SELECT ROWID AS id FROM messages INDEXED BY ${MAILBOX_DATE_WALK_INDEX}
            WHERE mailbox IN (${inbox.storage}) AND date_received < ?
          UNION ALL SELECT l.message_id AS id FROM labels l JOIN messages mm ON mm.ROWID = l.message_id
            WHERE l.mailbox_id IN (${inbox.labels}) AND mm.date_received < ?`,
        params: [before, before],
      },
    ],
  };
}

/**
 * Filters that decide which conversations a page walks to, but not which of a conversation's
 * messages it counts: where the inbox starts, and what Settled leaves out.
 */
function walkOnlyFilters(scope: ListScope, options: ListOptions): ReadonlyArray<Filter> {
  const filters: Array<Filter> = [];
  if (options.receivedSince !== undefined) {
    filters.push({ sql: "m.date_received >= ?", params: [options.receivedSince] });
  }
  if (options.receivedBefore !== undefined) {
    filters.push({ sql: "m.date_received < ?", params: [options.receivedBefore] });
  }
  if (options.unreadOnly === true) {
    filters.push({
      sql: `EXISTS (SELECT 1 FROM messages u INDEXED BY messages_conversation_id_index
        WHERE u.conversation_id = m.conversation_id AND u.deleted = 0 AND u.read = 0)`,
      params: [],
    });
  }
  const excluding = options.settledExcluding ?? [];
  const isSettled = scope._tag === "place" && scope.role === "archive";
  if (isSettled && excluding.length > 0) {
    filters.push({
      sql: "m.conversation_id NOT IN (SELECT value FROM json_each(?))",
      params: [JSON.stringify(excluding)],
    });
  }
  return filters;
}

/** Leaves out the conversations with a message in an inbox; null when there is no inbox. */
function withoutInboxMail(catalog: MailboxCatalog): Filter | null {
  const { storage, labels } = inboxSources(catalog);
  const inInbox: Array<string> = [];
  if (storage !== "") inInbox.push(`i.mailbox IN (${storage})`);
  if (labels !== "") {
    inInbox.push(
      `EXISTS (SELECT 1 FROM labels l WHERE l.message_id = i.ROWID AND +l.mailbox_id IN (${labels}))`,
    );
  }
  if (inInbox.length === 0) return null;
  return {
    sql: `NOT EXISTS (SELECT 1 FROM messages i INDEXED BY messages_conversation_id_index
      WHERE i.conversation_id = m.conversation_id AND i.deleted = 0 AND (${inInbox.join(" OR ")}))`,
    params: [],
  };
}

function planFor(catalog: MailboxCatalog, scope: ListScope, options: ListOptions): Plan {
  const isArchivePlace = scope._tag === "place" && scope.role === "archive";
  if (isArchivePlace && options.settledBefore !== undefined) {
    return settledPlan(catalog, scope.accountId, options.settledBefore);
  }
  const plan = scopePlan(catalog, scope);
  if (!isArchivePlace || options.settledWithoutInbox !== true) return plan;
  const withoutInbox = withoutInboxMail(catalog);
  if (withoutInbox === null) return plan;
  return withFilters(plan, [withoutInbox]);
}

export function listConversationPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  scope: ListScope,
  page: PageRequest,
  options: ListOptions = {},
): ConversationPage {
  const plan = planFor(catalog, scope, options);
  const walk = withFilters(plan, walkOnlyFilters(scope, options));
  const result = conversationPage(
    store,
    catalog,
    walk,
    { filters: plan.filters, matches: () => true },
    page,
    options.unreadOnly === true,
  );
  if (!showsOwnMail(catalog, scope)) return result;
  const recipients = recipientsByMessage(
    store,
    catalog,
    result.conversations.map((conversation) => Number(conversation.latest.id)),
  );
  return {
    ...result,
    conversations: result.conversations.map((conversation) => ({
      ...conversation,
      recipients: recipients.get(Number(conversation.latest.id)) ?? [],
    })),
  };
}

export function searchConversationPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  input: SearchRequest,
  page: PageRequest,
): ConversationPage {
  const plan = searchPlan(store, catalog, input);
  if (plan === null) return { conversations: [], nextCursor: null };
  return conversationPage(store, catalog, plan, searchMembers(store, catalog, input), page);
}

/** Whether a list shows a trash: a trash place, or one trash mailbox. */
function isTrashScope(catalog: MailboxCatalog, scope: ListScope | undefined): boolean {
  if (scope === undefined) return false;
  if (scope._tag === "place") return scope.role === "trash";
  if (scope._tag !== "mailbox") return false;
  return catalog.byRowId.get(Number(scope.mailboxId))?.role === "trash";
}

/** A conversation's messages, oldest first. Trashed messages show only from a trash. */
export function conversationRows(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  conversationId: number,
  scope: ListScope | undefined,
) {
  const storage = isTrashScope(catalog, scope)
    ? visibleStorage(catalog)
    : storageOutsideTrash(catalog);
  const sql = `SELECT ${summaryColumns(store.hasListIdHash)}
    FROM messages m INDEXED BY messages_conversation_id_index
    ${SUMMARY_JOINS}
    WHERE m.conversation_id = ? AND m.deleted = 0 AND m.mailbox IN (${idList(storage)})
    ORDER BY m.date_received ASC, m.ROWID ASC`;
  return store.statement(sql).all(conversationId);
}

export function rowById(store: OpenMailStore, rowId: number): SqlRow | undefined {
  return store
    .statement(
      `SELECT ${summaryColumns(store.hasListIdHash)}, m.deleted AS deleted FROM messages m ${SUMMARY_JOINS} WHERE m.ROWID = ?`,
    )
    .get(rowId);
}

export function rowsByMessageIdHash(store: OpenMailStore, hash: bigint): ReadonlyArray<SqlRow> {
  return store
    .statement(
      `SELECT ${summaryColumns(store.hasListIdHash)} FROM messages m INDEXED BY messages_message_id_mailbox_index ${SUMMARY_JOINS} WHERE m.message_id = ? AND m.deleted = 0`,
    )
    .all(hash);
}

export function rowsByGlobalId(store: OpenMailStore, globalId: number): ReadonlyArray<SqlRow> {
  return store
    .statement(
      `SELECT ${summaryColumns(store.hasListIdHash)} FROM messages m INDEXED BY messages_global_message_id_mailbox_index ${SUMMARY_JOINS} WHERE m.global_message_id = ? AND m.deleted = 0`,
    )
    .all(globalId);
}

/** Conversations of the scope with a flagged message there, newest flagged message first. */
export function flaggedConversationIds(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  scope: ListScope,
): ReadonlyArray<number> {
  const where = joinFilters([
    { sql: "m.flagged = 1 AND m.deleted = 0", params: [] },
    ...scopePlan(catalog, scope).filters,
  ]);
  const sql = `SELECT m.conversation_id AS conversationId, max(m.date_received) AS newest
    FROM messages m INDEXED BY messages_flagged_index
    WHERE ${where.sql}
    GROUP BY m.conversation_id
    ORDER BY newest DESC`;
  return store
    .statement(sql)
    .all(...where.params)
    .map((row) => numberColumn(row, "conversationId"));
}

/**
 * These conversations as rows of the scope, each over its messages there; empty ones are left out.
 * `settledBefore` widens an archive place the way a listing does.
 */
export function conversationsByIds(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  scope: ListScope,
  conversationIds: ReadonlyArray<number>,
  options: Pick<ListOptions, "settledBefore" | "settledWithoutInbox"> = {},
): ReadonlyArray<ConversationSummary> {
  const plan = planFor(catalog, scope, options);
  const selection: MemberSelection = { filters: plan.filters, matches: () => true };
  const members = membersByConversation(store, selection, [...new Set(conversationIds)]);
  const kept = [...members.values()].flatMap((memberRows) => {
    const newest = memberRows[0];
    return newest === undefined ? [] : [[numberColumn(newest, "rowId"), memberRows] as const];
  });
  const latestRows = rowsByIds(
    store,
    kept.map(([newestRowId]) => newestRowId),
  );
  const conversations: Array<ConversationSummary> = [];
  for (const [newestRowId, memberRows] of kept) {
    const latestRow = latestRows.get(newestRowId);
    if (latestRow === undefined) continue;
    conversations.push(toConversation(latestRow, memberRows, catalog));
  }
  return conversations;
}

interface InboxCount {
  readonly membership: string;
  readonly count: number;
}

/**
 * The last inbox conversation counts per open store, unified and per account, each with the inbox
 * membership it was counted at.
 */
const inboxCounts = new WeakMap<OpenMailStore, Map<string, InboxCount>>();

/**
 * Which messages the inboxes hold, as a count and a sum of row ids read from covering indexes in
 * about a millisecond. It changes when a message enters or leaves an inbox, and never with its
 * read or flag state.
 */
function inboxMembership(store: OpenMailStore, storage: string, labels: string): string {
  const parts: Array<string> = [];
  if (storage !== "") {
    const row = store
      .statement(
        `SELECT count(*) AS n, total(ROWID) AS s FROM messages WHERE deleted = 0 AND mailbox IN (${storage})`,
      )
      .get();
    parts.push(row === undefined ? "" : `${numberColumn(row, "n")}:${numberColumn(row, "s")}`);
  }
  if (labels !== "") {
    const row = store
      .statement(
        `SELECT count(*) AS n, total(message_id) AS s FROM labels WHERE mailbox_id IN (${labels})`,
      )
      .get();
    parts.push(row === undefined ? "" : `${numberColumn(row, "n")}:${numberColumn(row, "s")}`);
  }
  return `${storage}|${labels}|${parts.join("|")}`;
}

/**
 * How many conversations the unified inbox holds, each counted once. Counting a large Gmail inbox
 * through its labels takes tens of milliseconds, so the count is kept until a message enters or
 * leaves an inbox; reading or flagging mail never counts again.
 */
export function inboxConversationCount(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  accountId?: AccountId,
): number {
  const { storage, labels } = inboxSources(catalog, accountId);
  const membership = inboxMembership(store, storage, labels);
  const counts = inboxCounts.get(store) ?? new Map<string, InboxCount>();
  inboxCounts.set(store, counts);
  const known = counts.get(accountId ?? "");
  if (known !== undefined && known.membership === membership) return known.count;
  const sources: Array<string> = [];
  if (storage !== "") {
    sources.push(
      `SELECT conversation_id AS conversation FROM messages
       WHERE deleted = 0 AND mailbox IN (${storage})`,
    );
  }
  if (labels !== "") {
    sources.push(
      `SELECT m.conversation_id AS conversation FROM labels l JOIN messages m ON m.ROWID = l.message_id
       WHERE l.mailbox_id IN (${labels}) AND m.deleted = 0`,
    );
  }
  if (sources.length === 0) return 0;
  const row = store
    .statement(`SELECT count(DISTINCT conversation) AS n FROM (${sources.join(" UNION ALL ")})`)
    .get();
  const count = row === undefined ? 0 : numberColumn(row, "n");
  counts.set(accountId ?? "", { membership, count });
  return count;
}
