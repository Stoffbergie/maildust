// @effect-diagnostics nodeBuiltinImport:off -- Statement parameters are node:sqlite values.
import type { SQLInputValue } from "node:sqlite";

import type {
  InboxUnreadCount,
  ListScope,
  MailboxRole,
  MessagePage,
  ScopeCounts,
  SearchField,
} from "@mailbridge/contracts";

import type { CatalogMailbox, MailboxCatalog } from "./mailboxCatalog.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import {
  encodeCursor,
  numberColumn,
  SUMMARY_COLUMNS,
  SUMMARY_JOINS,
  toSummary,
  type SqlRow,
} from "./messageRows.ts";

/**
 * Below this many candidate rows a query reads them all and sorts; above it, walking a date index
 * newest first reaches a page sooner. Walking costs about page size × total ÷ matches rows.
 */
const CANDIDATE_LIMIT = 3_000;
const DATE_WALK_INDEX = "messages_deleted_date_received_index";
const MAILBOX_DATE_WALK_INDEX = "messages_mailbox_date_received_index";
const HIDDEN_FROM_FLAGGED_AND_UNREAD = new Set<MailboxRole>(["trash", "junk", "sent", "drafts"]);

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
}

function idList(mailboxes: ReadonlyArray<CatalogMailbox>): string {
  return mailboxes.map((mailbox) => mailbox.rowId).join(", ");
}

function visibleStorage(catalog: MailboxCatalog) {
  return catalog.mailboxes.filter((mailbox) => mailbox.visible && mailbox.sourceRowId === null);
}

function sumOf(mailboxes: ReadonlyArray<CatalogMailbox>, count: "totalCount" | "unreadCount") {
  return mailboxes.reduce((total, mailbox) => total + mailbox[count], 0);
}

function eligibleForFlaggedAndUnread(catalog: MailboxCatalog, accountId: string | undefined) {
  return visibleStorage(catalog).filter(
    (mailbox) =>
      !HIDDEN_FROM_FLAGGED_AND_UNREAD.has(mailbox.role) &&
      (accountId === undefined || mailbox.accountId === accountId),
  );
}

function scopePlan(catalog: MailboxCatalog, scope: ListScope | undefined): Plan {
  if (scope === undefined) {
    return {
      filters: [{ sql: `m.mailbox IN (${idList(visibleStorage(catalog))})`, params: [] }],
      walkIndex: DATE_WALK_INDEX,
      candidates: [],
    };
  }
  switch (scope._tag) {
    case "unifiedInbox": {
      const inboxes = catalog.mailboxes.filter(
        (mailbox) => mailbox.visible && mailbox.role === "inbox",
      );
      const storage = inboxes.filter((mailbox) => mailbox.sourceRowId === null);
      const labels = inboxes.filter((mailbox) => mailbox.sourceRowId !== null);
      const isSmall = sumOf(inboxes, "totalCount") <= CANDIDATE_LIMIT;
      return {
        filters: [
          {
            sql: `(m.mailbox IN (${idList(storage)}) OR EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND l.mailbox_id IN (${idList(labels)})))`,
            params: [],
          },
        ],
        walkIndex: DATE_WALK_INDEX,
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
            sql: "EXISTS (SELECT 1 FROM labels l WHERE l.message_id = m.ROWID AND l.mailbox_id = ?)",
            params: [mailbox.rowId],
          },
        ],
        walkIndex: DATE_WALK_INDEX,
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
      const eligible = eligibleForFlaggedAndUnread(catalog, scope.accountId);
      return {
        filters: [{ sql: `m.flagged = 1 AND m.mailbox IN (${idList(eligible)})`, params: [] }],
        walkIndex: DATE_WALK_INDEX,
        candidates: [
          {
            sql: "SELECT ROWID AS id FROM messages INDEXED BY messages_flagged_index WHERE flagged = 1",
            params: [],
          },
        ],
      };
    }
    case "unread": {
      const eligible = eligibleForFlaggedAndUnread(catalog, scope.accountId);
      const isSmall = sumOf(eligible, "unreadCount") <= CANDIDATE_LIMIT;
      return {
        filters: [{ sql: `m.read = 0 AND m.mailbox IN (${idList(eligible)})`, params: [] }],
        walkIndex: DATE_WALK_INDEX,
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

function readRows(store: OpenMailStore, plan: Plan, page: PageRequest): ReadonlyArray<SqlRow> {
  const where = joinFilters([
    { sql: "m.deleted = 0", params: [] },
    ...plan.filters,
    ...keysetFilter(page),
  ]);
  const fetchLimit = page.limit + 1;
  if (plan.candidates.length > 0) {
    const candidates = unionOf(plan.candidates);
    if (countUpTo(store, candidates, CANDIDATE_LIMIT + 1) <= CANDIDATE_LIMIT) {
      const sql = `SELECT ${SUMMARY_COLUMNS}
        FROM (
          SELECT m.ROWID AS id, m.date_received AS receivedAt
          FROM (SELECT DISTINCT id FROM (${candidates.sql})) c
          CROSS JOIN messages m ON m.ROWID = c.id
          WHERE ${where.sql}
          ORDER BY +m.date_received DESC, m.ROWID DESC
          LIMIT ?
        ) page
        CROSS JOIN messages m ON m.ROWID = page.id
        ${SUMMARY_JOINS}
        ORDER BY page.receivedAt DESC, page.id DESC`;
      return store.statement(sql).all(...candidates.params, ...where.params, fetchLimit);
    }
  }
  const sql = `SELECT ${SUMMARY_COLUMNS}
    FROM messages m INDEXED BY ${plan.walkIndex}
    ${SUMMARY_JOINS}
    WHERE ${where.sql}
    ORDER BY m.date_received DESC, m.ROWID DESC
    LIMIT ?`;
  return store.statement(sql).all(...where.params, fetchLimit);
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
export function scopeCounts(store: OpenMailStore, catalog: MailboxCatalog): ScopeCounts {
  const eligible = idList(eligibleForFlaggedAndUnread(catalog, undefined));
  if (eligible === "") return { flagged: 0, unread: 0 };
  const flagged = store
    .statement(
      `SELECT count(*) AS n FROM messages INDEXED BY messages_flagged_index
       WHERE flagged = 1 AND deleted = 0 AND mailbox IN (${eligible})`,
    )
    .get();
  const unread = store
    .statement(
      `SELECT count(*) AS n FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
       WHERE read = 0 AND deleted = 0 AND mailbox IN (${eligible})`,
    )
    .get();
  return {
    flagged: flagged === undefined ? 0 : numberColumn(flagged, "n"),
    unread: unread === undefined ? 0 : numberColumn(unread, "n"),
  };
}

/** Conversations in the unified inbox with an unread message there, counted once each. */
export function inboxUnreadCount(store: OpenMailStore, catalog: MailboxCatalog): InboxUnreadCount {
  const inboxes = catalog.mailboxes.filter(
    (mailbox) => mailbox.visible && mailbox.role === "inbox",
  );
  const storage = idList(inboxes.filter((mailbox) => mailbox.sourceRowId === null));
  const labels = idList(inboxes.filter((mailbox) => mailbox.sourceRowId !== null));
  const sources: Array<string> = [];
  if (storage !== "") {
    sources.push(
      `SELECT conversation_id AS conversation FROM messages INDEXED BY messages_read_deleted_global_message_id_mailbox_read0_deleted0_index
       WHERE read = 0 AND deleted = 0 AND mailbox IN (${storage})`,
    );
  }
  if (labels !== "") {
    sources.push(
      `SELECT m.conversation_id AS conversation FROM labels l JOIN messages m ON m.ROWID = l.message_id
       WHERE l.mailbox_id IN (${labels}) AND m.read = 0 AND m.deleted = 0`,
    );
  }
  if (sources.length === 0) return { conversations: 0 };
  const row = store
    .statement(
      `SELECT count(DISTINCT conversation) AS n FROM (${sources.join(" UNION ALL ")})`,
    )
    .get();
  return { conversations: row === undefined ? 0 : numberColumn(row, "n") };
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

function idsAsJson(
  store: OpenMailStore,
  sql: string,
  params: ReadonlyArray<SQLInputValue>,
): string | null {
  const statement = store.statement(sql);
  const ids = statement.all(...params).map((row) => numberColumn(row, "id"));
  if (ids.length === 0) return null;
  return JSON.stringify(ids);
}

export function searchPage(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  input: {
    readonly query: string;
    readonly fields: ReadonlyArray<SearchField>;
    readonly scope: ListScope | undefined;
  },
  page: PageRequest,
): MessagePage {
  const pattern = likePattern(input.query);
  const matchers: Array<Filter> = [];
  const candidates: Array<Filter> = [];
  if (input.fields.includes("subject")) {
    const subjectIds = idsAsJson(
      store,
      "SELECT ROWID AS id FROM subjects WHERE subject LIKE ? ESCAPE '\\'",
      [pattern],
    );
    if (subjectIds !== null) {
      matchers.push({ sql: "m.subject IN (SELECT value FROM json_each(?))", params: [subjectIds] });
      candidates.push({
        sql: "SELECT ROWID AS id FROM messages WHERE subject IN (SELECT value FROM json_each(?))",
        params: [subjectIds],
      });
    }
  }
  if (input.fields.includes("sender")) {
    const senderIds = idsAsJson(
      store,
      "SELECT ROWID AS id FROM addresses WHERE address LIKE ?1 ESCAPE '\\' OR comment LIKE ?1 ESCAPE '\\'",
      [pattern],
    );
    if (senderIds !== null) {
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
  if (matchers.length === 0) return { messages: [], nextCursor: null };
  const scope = scopePlan(catalog, input.scope);
  const matcher: Filter = {
    sql: `(${matchers.map((filter) => filter.sql).join(" OR ")})`,
    params: matchers.flatMap((filter) => filter.params),
  };
  const searchCandidates = unionOf(candidates);
  const searchIsSmall = countUpTo(store, searchCandidates, CANDIDATE_LIMIT + 1) <= CANDIDATE_LIMIT;
  const plan: Plan = {
    filters: [...scope.filters, matcher],
    walkIndex: scope.walkIndex,
    candidates: searchIsSmall ? candidates : scope.candidates,
  };
  return toPage(readRows(store, plan, page), catalog, page);
}

export function conversationRows(
  store: OpenMailStore,
  catalog: MailboxCatalog,
  conversationId: number,
) {
  const sql = `SELECT ${SUMMARY_COLUMNS}
    FROM messages m INDEXED BY messages_conversation_id_index
    ${SUMMARY_JOINS}
    WHERE m.conversation_id = ? AND m.deleted = 0 AND m.mailbox IN (${idList(visibleStorage(catalog))})
    ORDER BY m.date_received ASC, m.ROWID ASC`;
  return store.statement(sql).all(conversationId);
}

export function rowById(store: OpenMailStore, rowId: number): SqlRow | undefined {
  return store
    .statement(
      `SELECT ${SUMMARY_COLUMNS}, m.deleted AS deleted FROM messages m ${SUMMARY_JOINS} WHERE m.ROWID = ?`,
    )
    .get(rowId);
}

export function rowsByMessageIdHash(store: OpenMailStore, hash: bigint): ReadonlyArray<SqlRow> {
  return store
    .statement(
      `SELECT ${SUMMARY_COLUMNS} FROM messages m INDEXED BY messages_message_id_mailbox_index ${SUMMARY_JOINS} WHERE m.message_id = ? AND m.deleted = 0`,
    )
    .all(hash);
}

export function rowsByGlobalId(store: OpenMailStore, globalId: number): ReadonlyArray<SqlRow> {
  return store
    .statement(
      `SELECT ${SUMMARY_COLUMNS} FROM messages m INDEXED BY messages_global_message_id_mailbox_index ${SUMMARY_JOINS} WHERE m.global_message_id = ? AND m.deleted = 0`,
    )
    .all(globalId);
}
