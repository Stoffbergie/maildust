import {
  AccountNotFoundError,
  AttachmentId,
  AttachmentNotDownloadedError,
  AttachmentNotFoundError,
  ConversationId,
  DEFAULT_PAGE_SIZE,
  InvalidCursorError,
  MailboxNotFoundError,
  MessageNotFoundError,
  type Account,
  type Address,
  type AttachmentMeta,
  type ListScope,
  type MessageCursor,
  type MessageDetail,
  type MessageRef,
  type MessageSummary,
  type SearchField,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { readAppleAccounts, type AppleAccount } from "./appleAccounts.ts";
import { readRoleHints } from "./mailboxRoleHints.ts";
import {
  attachmentBytes,
  messageContent,
  messageDataDirectory,
  parseMessageFile,
  readMessageFileAt,
  statMessageFile,
  type ParsedMessage,
} from "./emlxMessage.ts";
import {
  isImportedMailbox,
  readCatalog,
  toAccounts,
  toMailbox,
  type MailboxCatalog,
} from "./mailboxCatalog.ts";
import * as MailStore from "./MailStore.ts";
import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import type { OpenMailStore } from "./MailStoreDatabase.ts";
import {
  conversationRows,
  conversationsByIds,
  flaggedConversationIds,
  inboxConversationCount,
  inboxConversationIdsSince,
  inboxUnread,
  inboxUnreadAmong,
  type UnreadConversation,
  listConversationPage,
  listPage,
  rowById,
  rowsByGlobalId,
  rowsByMessageIdHash,
  scopeCounts,
  searchConversationPage,
  searchPage,
  type PageRequest,
} from "./messageQueries.ts";
import {
  decodeCursor,
  encodeCursor,
  headerMatches,
  isoFromUnixSeconds,
  keyLookupFor,
  messageKeyFor,
  numberColumn,
  readableName,
  textColumn,
  toSummary,
  type SqlRow,
} from "./messageRows.ts";
import * as SearchIndexer from "./SearchIndexer.ts";
import { readSentIdentities, type SentIdentity } from "./sentIdentities.ts";
import { repairSomeNames } from "./storedNames.ts";
import { unsubscribeOfferOf } from "./unsubscribeHeaders.ts";

const ALL_SEARCH_FIELDS: ReadonlyArray<SearchField> = ["subject", "sender", "body"];
const ACCOUNTS_CACHE_MILLIS = 5 * 60 * 1000;
const ACTIVE_NAME_REPAIR_INTERVAL = "15 seconds";
const IDLE_NAME_REPAIR_INTERVAL = "5 minutes";
const RECIPIENT_TO = 0;
const RECIPIENT_CC = 1;

/** An ISO time as the unix seconds Mail stores received times in. */
function unreadInInbox(unread: UnreadConversation): MailStore.UnreadInInbox {
  return {
    conversationId: ConversationId.make(String(unread.conversation)),
    accountId: unread.accountId,
  };
}

function unixSecondsOf(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

/** How many of a conversation's keys are tried, newest first, to find it again. */
const MAX_KEYS_TRIED = 25;

interface LocatedMessage {
  readonly summary: MessageSummary;
  readonly rowId: number;
  readonly dataDirectory: string | null;
  readonly messageIdHeader: string | null;
  readonly sentAtSeconds: number | null;
}

/** Every row of a message in a visible mailbox, found by its key. */
function visibleRowsByKey(store: OpenMailStore, key: MessageRef["key"]): ReadonlyArray<SqlRow> {
  const lookup = keyLookupFor(key);
  const candidates =
    lookup._tag === "messageId"
      ? rowsByMessageIdHash(store, lookup.hash).filter((row) =>
          headerMatches(textColumn(row, "messageIdHeader"), lookup),
        )
      : rowsByGlobalId(store, lookup.globalId);
  const catalog = readCatalog(store);
  return candidates.filter(
    (row) => catalog.byRowId.get(numberColumn(row, "mailboxRowId"))?.visible === true,
  );
}

/**
 * Finds a message by id, or by its key when the id went stale because the message moved. The
 * fallback stays in the account of the ref's mailbox: the copy in that mailbox, or the account's
 * only copy.
 */
function findRow(store: OpenMailStore, ref: MessageRef): SqlRow | null {
  const byId = rowById(store, Number(ref.id));
  if (
    byId !== undefined &&
    numberColumn(byId, "deleted") === 0 &&
    messageKeyFor(textColumn(byId, "messageIdHeader"), numberColumn(byId, "globalId")) === ref.key
  ) {
    return byId;
  }
  const visible = visibleRowsByKey(store, ref.key);
  const sameMailbox = visible.find(
    (row) => String(numberColumn(row, "mailboxRowId")) === ref.mailboxId,
  );
  if (sameMailbox !== undefined) return sameMailbox;
  const catalog = readCatalog(store);
  const accountId = catalog.byRowId.get(Number(ref.mailboxId))?.accountId;
  if (accountId === undefined) return null;
  const sameAccount = visible.filter(
    (row) => catalog.byRowId.get(numberColumn(row, "mailboxRowId"))?.accountId === accountId,
  );
  if (sameAccount.length !== 1) return null;
  return sameAccount[0] ?? null;
}

function locate(store: OpenMailStore, ref: MessageRef): LocatedMessage | null {
  const row = findRow(store, ref);
  if (row === null) return null;
  const catalog = readCatalog(store);
  const rowId = numberColumn(row, "rowId");
  const mailbox = catalog.byRowId.get(numberColumn(row, "mailboxRowId"));
  const sentAt = store
    .statement("SELECT date_sent AS sentAt FROM messages WHERE ROWID = ?")
    .get(rowId);
  return {
    summary: toSummary(row, catalog),
    rowId,
    dataDirectory:
      mailbox === undefined ? null : messageDataDirectory(store.location, mailbox, rowId),
    messageIdHeader: textColumn(row, "messageIdHeader"),
    sentAtSeconds:
      sentAt === undefined || sentAt.sentAt === null ? null : numberColumn(sentAt, "sentAt"),
  };
}

/** Mail's parsed send date; the message file's own header can be malformed. */
function sentAtOf(located: LocatedMessage): string | null {
  if (located.sentAtSeconds === null) return null;
  return isoFromUnixSeconds(located.sentAtSeconds);
}

/** What the index alone knows about a message whose file Mail has not downloaded. */
function detailFromIndex(store: OpenMailStore, located: LocatedMessage): MessageDetail {
  const to: Array<Address> = [];
  const cc: Array<Address> = [];
  const recipients = store
    .statement(
      `SELECT r.type AS type, a.address AS address, a.comment AS name
       FROM recipients r JOIN addresses a ON a.ROWID = r.address
       WHERE r.message = ? ORDER BY r.type, r.position`,
    )
    .all(located.rowId);
  for (const recipient of recipients) {
    const address = textColumn(recipient, "address") ?? "";
    if (address === "") continue;
    const name = readableName(
      address,
      textColumn(recipient, "name"),
      readCatalog(store).nameRepairs,
    );
    const entry: Address = { name, address };
    const type = numberColumn(recipient, "type");
    if (type === RECIPIENT_TO) to.push(entry);
    if (type === RECIPIENT_CC) cc.push(entry);
  }
  const attachments: Array<AttachmentMeta> = store
    .statement("SELECT attachment_id AS id, name FROM attachments WHERE message = ? ORDER BY ROWID")
    .all(located.rowId)
    .flatMap((row) => {
      const id = textColumn(row, "id");
      if (id === null || id === "") return [];
      return [
        {
          id: AttachmentId.make(id),
          fileName: textColumn(row, "name") ?? `part-${id}`,
          mimeType: "application/octet-stream",
          size: 0,
          isInline: false,
          contentId: null,
          isDownloaded: false,
        },
      ];
    });
  return {
    summary: located.summary,
    sentAt: sentAtOf(located),
    to,
    cc,
    bcc: [],
    replyTo: [],
    replyHeaders: { messageId: located.messageIdHeader, inReplyTo: null, references: [] },
    body: { html: null, text: null, isDownloaded: false },
    attachments,
  };
}

function hasIndexedAttachment(store: OpenMailStore, rowId: number, attachmentId: string): boolean {
  return (
    store
      .statement("SELECT 1 AS found FROM attachments WHERE message = ? AND attachment_id = ?")
      .get(rowId, attachmentId) !== undefined
  );
}

const decodePage = Effect.fn("MailStoreReal.decodePage")(function* (
  cursor: MessageCursor | undefined,
  limit: number | undefined,
) {
  const size = limit ?? DEFAULT_PAGE_SIZE;
  if (cursor === undefined) {
    const firstPage: PageRequest = { after: null, limit: size };
    return firstPage;
  }
  const after = decodeCursor(cursor);
  if (after === null) return yield* new InvalidCursorError();
  const nextPage: PageRequest = { after, limit: size };
  return nextPage;
});

const checkAccount = Effect.fn("MailStoreReal.checkAccount")(function* (
  catalog: MailboxCatalog,
  accountId: Account["id"],
) {
  if (!catalog.accounts.some((account) => account.id === accountId)) {
    return yield* new AccountNotFoundError({ accountId });
  }
});

const checkScope = Effect.fn("MailStoreReal.checkScope")(function* (
  catalog: MailboxCatalog,
  scope: ListScope,
) {
  if (scope._tag === "mailbox") {
    const mailbox = catalog.byRowId.get(Number(scope.mailboxId));
    if (mailbox === undefined || !mailbox.visible) {
      return yield* new MailboxNotFoundError({ mailboxId: scope.mailboxId });
    }
  }
  const hasAccountFilter =
    scope._tag === "flagged" ||
    scope._tag === "unread" ||
    scope._tag === "place" ||
    scope._tag === "snoozed";
  if (hasAccountFilter && scope.accountId !== undefined) {
    yield* checkAccount(catalog, scope.accountId);
  }
});

interface AccountDetails {
  readonly appleAccounts: ReadonlyMap<string, AppleAccount>;
  readonly sentIdentities: ReadonlyMap<MessageSummary["accountId"], SentIdentity>;
}

const PARSED_CACHE_TTL_MILLIS = 60_000;
const MAX_PARSED_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_PARSED_CACHE_ENTRIES = 32;

interface CachedParsedMessage {
  readonly parsed: ParsedMessage;
  readonly bytes: number;
  readonly cachedAt: number;
}

function estimateParsedBytes(parsed: ParsedMessage): number {
  let bytes = 4096;
  if (parsed.mail.html !== null) bytes += parsed.mail.html.length * 2;
  if (parsed.mail.text !== null) bytes += parsed.mail.text.length * 2;
  const seenBuffers = new Set<ArrayBufferLike>();
  for (const part of parsed.attachments) {
    if (part.source === null || part.source.content._tag !== "raw") continue;
    const retained = part.source.content.body;
    if (!seenBuffers.has(retained.buffer)) {
      seenBuffers.add(retained.buffer);
      bytes += retained.buffer.byteLength;
    }
  }
  return bytes;
}

function makeParsedMessageCache() {
  const entries = new Map<string, CachedParsedMessage>();
  let totalBytes = 0;

  const remove = (key: string, entry: CachedParsedMessage) => {
    entries.delete(key);
    totalBytes = Math.max(0, totalBytes - entry.bytes);
  };

  const pruneExpired = (now: number) => {
    for (const [key, entry] of entries) {
      if (now - entry.cachedAt >= PARSED_CACHE_TTL_MILLIS) remove(key, entry);
    }
  };

  return {
    get(key: string, now: number): ParsedMessage | null {
      const entry = entries.get(key);
      if (entry === undefined) return null;
      if (now - entry.cachedAt >= PARSED_CACHE_TTL_MILLIS) {
        remove(key, entry);
        return null;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.parsed;
    },
    set(key: string, parsed: ParsedMessage, now: number): void {
      const bytes = estimateParsedBytes(parsed);
      if (bytes > MAX_PARSED_CACHE_BYTES) return;
      const existing = entries.get(key);
      if (existing !== undefined) remove(key, existing);
      pruneExpired(now);
      for (const [oldKey, oldEntry] of entries) {
        if (
          entries.size < MAX_PARSED_CACHE_ENTRIES &&
          totalBytes + bytes <= MAX_PARSED_CACHE_BYTES
        ) {
          break;
        }
        remove(oldKey, oldEntry);
      }
      entries.set(key, { parsed, bytes, cachedAt: now });
      totalBytes += bytes;
    },
  };
}

const make = Effect.gen(function* () {
  const database = yield* MailStoreDatabase.MailStoreDatabase;
  const indexer = yield* SearchIndexer.SearchIndexer;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const accountsDatabasePath = `${home}/Library/Accounts/Accounts4.sqlite`;
  const accountDetailsCache = yield* Ref.make<{
    readonly key: string;
    readonly readAtMillis: number;
    readonly details: AccountDetails;
  } | null>(null);

  const accountDetailsFor = Effect.fn("MailStoreReal.accountDetailsFor")(function* (
    catalog: MailboxCatalog,
  ) {
    const identifiers = catalog.accounts.map((account) => account.id);
    const key = identifiers.join(",");
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(accountDetailsCache);
    if (
      cached !== null &&
      cached.key === key &&
      now - cached.readAtMillis < ACCOUNTS_CACHE_MILLIS
    ) {
      return cached.details;
    }
    const accounts = yield* Effect.try({
      try: () => readAppleAccounts(accountsDatabasePath, identifiers),
      catch: () => "unreadable" as const,
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning("The macOS accounts database could not be read").pipe(
          Effect.as(new Map<string, AppleAccount>()),
        ),
      ),
    );
    const knownAddresses = new Map(
      catalog.accounts.map((account) => [account.id, accounts.get(account.id)?.identities ?? []]),
    );
    const sentIdentities = yield* database.use((store) =>
      readSentIdentities(store, catalog, knownAddresses),
    );
    const details: AccountDetails = { appleAccounts: accounts, sentIdentities };
    yield* Ref.set(accountDetailsCache, { key, readAtMillis: now, details });
    return details;
  });

  const listAccounts = Effect.gen(function* () {
    const catalog = yield* database.use(readCatalog);
    const details = yield* accountDetailsFor(catalog);
    const accounts: ReadonlyArray<Account> = toAccounts(
      catalog,
      details.appleAccounts,
      details.sentIdentities,
    );
    return accounts;
  }).pipe(Effect.withSpan("MailStoreReal.listAccounts"));

  const listMailboxes = database
    .use((store) =>
      readCatalog(store)
        .mailboxes.filter((mailbox) => mailbox.visible)
        .map(toMailbox),
    )
    .pipe(Effect.withSpan("MailStoreReal.listMailboxes"));

  const withFileSystem = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
    Effect.provideService(effect, FileSystem.FileSystem, fileSystem);

  const locateOrFail = Effect.fn("MailStoreReal.locate")(function* (ref: MessageRef) {
    const located = yield* database.use((store) => locate(store, ref));
    if (located === null) return yield* new MessageNotFoundError({ messageKey: ref.key });
    return located;
  });

  const parsedCache = makeParsedMessageCache();

  const readParsed = Effect.fn("MailStoreReal.readParsed")(function* (located: LocatedMessage) {
    if (located.dataDirectory === null) return null;
    const stat = yield* statMessageFile(located.dataDirectory, located.rowId);
    if (stat === null) return null;
    const now = yield* Clock.currentTimeMillis;
    const cacheKey =
      stat.mtimeMillis === null ? null : `${stat.path}\0${stat.mtimeMillis}\0${stat.size}`;
    if (cacheKey !== null) {
      const cached = parsedCache.get(cacheKey, now);
      if (cached !== null) return cached;
    }
    const file = yield* readMessageFileAt(stat.path, stat.isPartial);
    if (file === null) return null;
    const parsed = yield* parseMessageFile(file, located.dataDirectory, located.rowId).pipe(
      Effect.catchTags({ MessageParseError: () => Effect.succeed(null) }),
    );
    const isFullyDownloaded =
      parsed !== null && parsed.attachments.every((attachment) => attachment.meta.isDownloaded);
    if (parsed !== null && cacheKey !== null && isFullyDownloaded) {
      parsedCache.set(cacheKey, parsed, now);
    }
    return parsed;
  });

  const getMessageDetail = Effect.fn("MailStoreReal.getMessageDetail")(function* (ref: MessageRef) {
    const located = yield* locateOrFail(ref);
    const parsed = yield* readParsed(located);
    if (parsed === null) return yield* database.use((store) => detailFromIndex(store, located));
    const content = yield* messageContent(parsed);
    const detail: MessageDetail = {
      summary: located.summary,
      sentAt: sentAtOf(located),
      ...content,
      ...unsubscribeOfferOf(parsed.mail, located.summary.from.address),
    };
    return detail;
  }, withFileSystem);

  const getAttachment = Effect.fn("MailStoreReal.getAttachment")(function* (
    ref: MessageRef,
    attachmentId: AttachmentId,
  ) {
    const located = yield* locateOrFail(ref);
    const parsed = yield* readParsed(located);
    if (parsed === null) {
      const known = yield* database.use((store) =>
        hasIndexedAttachment(store, located.rowId, attachmentId),
      );
      if (known)
        return yield* new AttachmentNotDownloadedError({ messageKey: ref.key, attachmentId });
      return yield* new AttachmentNotFoundError({ messageKey: ref.key, attachmentId });
    }
    const attachment = parsed.attachments.find((candidate) => candidate.meta.id === attachmentId);
    if (attachment === undefined) {
      return yield* new AttachmentNotFoundError({ messageKey: ref.key, attachmentId });
    }
    const data = yield* attachmentBytes(attachment);
    if (data === null) {
      return yield* new AttachmentNotDownloadedError({ messageKey: ref.key, attachmentId });
    }
    return {
      id: attachment.meta.id,
      fileName: attachment.meta.fileName,
      mimeType: attachment.meta.mimeType,
      data,
    };
  }, withFileSystem);

  yield* Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      database.use((store) => repairSomeNames(store, readCatalog(store).byRowId, now)),
    ),
    Effect.orElseSucceed(() => false),
    Effect.flatMap((hasPending) =>
      Effect.sleep(hasPending ? ACTIVE_NAME_REPAIR_INTERVAL : IDLE_NAME_REPAIR_INTERVAL),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return MailStore.MailStore.of({
    access: database.access,
    listAccounts,
    listMailboxes,
    listMessages: Effect.fn("MailStoreReal.listMessages")(function* (input) {
      const page = yield* decodePage(input.cursor, input.limit);
      yield* checkScope(yield* database.use(readCatalog), input.scope);
      return yield* database.use((store) => listPage(store, readCatalog(store), input.scope, page));
    }),
    searchMessages: Effect.fn("MailStoreReal.searchMessages")(function* (input) {
      const page = yield* decodePage(input.cursor, input.limit);
      if (input.scope !== undefined)
        yield* checkScope(yield* database.use(readCatalog), input.scope);
      const search = {
        query: input.query,
        fields: input.fields ?? ALL_SEARCH_FIELDS,
        scope: input.scope,
      };
      return yield* database.use((store) => searchPage(store, readCatalog(store), search, page));
    }),
    cursorAt: ({ receivedAt, messageId }) =>
      encodeCursor(
        Math.floor(receivedAt / 1000),
        messageId === null ? Number.MAX_SAFE_INTEGER : Number(messageId),
      ),
    cursorTime: (cursor) => {
      const position = decodeCursor(cursor);
      return position === null ? null : position.receivedAt * 1000;
    },
    snapshot: database.readTransaction,
    listConversations: Effect.fn("MailStoreReal.listConversations")(function* (
      input,
      options = {},
    ) {
      const page = yield* decodePage(input.cursor, input.limit);
      yield* checkScope(yield* database.use(readCatalog), input.scope);
      const listOptions = {
        ...(options.receivedSince === undefined
          ? {}
          : { receivedSince: unixSecondsOf(options.receivedSince) }),
        ...(options.receivedBefore === undefined
          ? {}
          : { receivedBefore: unixSecondsOf(options.receivedBefore) }),
        ...(options.unreadOnly === true ? { unreadOnly: true } : {}),
        ...(options.settledBefore === undefined
          ? {}
          : { settledBefore: unixSecondsOf(options.settledBefore) }),
        settledExcluding: (options.settledExcluding ?? [])
          .map(Number)
          .filter((conversationId) => Number.isInteger(conversationId)),
        settledWithoutInbox: options.settledWithoutInbox === true,
      };
      return yield* database.use((store) =>
        listConversationPage(store, readCatalog(store), input.scope, page, listOptions),
      );
    }),
    inboxConversationIdsSince: Effect.fn("MailStoreReal.inboxConversationIdsSince")(
      function* (since, accountId) {
        return yield* database.use((store) =>
          inboxConversationIdsSince(store, readCatalog(store), unixSecondsOf(since), accountId).map(
            (id) => ConversationId.make(String(id)),
          ),
        );
      },
    ),
    inboxUnreadAmong: Effect.fn("MailStoreReal.inboxUnreadAmong")(function* (conversationIds) {
      const rowIds = conversationIds
        .map(Number)
        .filter((conversationId) => Number.isInteger(conversationId));
      return yield* database.use((store) =>
        inboxUnreadAmong(store, readCatalog(store), rowIds).map(unreadInInbox),
      );
    }),
    searchConversations: Effect.fn("MailStoreReal.searchConversations")(function* (input, within) {
      const page = yield* decodePage(input.cursor, input.limit);
      const catalog = yield* database.use(readCatalog);
      if (input.scope !== undefined) yield* checkScope(catalog, input.scope);
      const accountFilter = input.filters?.accountId;
      if (accountFilter !== undefined) yield* checkAccount(catalog, accountFilter);
      const search = {
        query: input.query,
        fields: input.fields ?? ALL_SEARCH_FIELDS,
        scope: input.scope,
        filters: input.filters,
        messageIds: within?.map(Number).filter((messageId) => Number.isInteger(messageId)),
      };
      return yield* database.use((store) =>
        searchConversationPage(store, readCatalog(store), search, page),
      );
    }),
    getConversation: Effect.fn("MailStoreReal.getConversation")(function* (input) {
      const conversationId = Number(input.conversationId);
      const messages = Number.isInteger(conversationId)
        ? yield* database.use((store) => {
            const catalog = readCatalog(store);
            return conversationRows(store, catalog, conversationId, input.scope).map((row) =>
              toSummary(row, catalog),
            );
          })
        : [];
      return { conversationId: input.conversationId, messages };
    }),
    countScopes: database
      .use((store) => scopeCounts(store, readCatalog(store)))
      .pipe(Effect.withSpan("MailStoreReal.countScopes")),
    inboxUnread: database
      .use((store) => inboxUnread(store, readCatalog(store)).map(unreadInInbox))
      .pipe(Effect.withSpan("MailStoreReal.inboxUnread")),
    countInboxConversations: Effect.fn("MailStoreReal.countInboxConversations")(
      function* (accountId) {
        return yield* database.use((store) =>
          inboxConversationCount(store, readCatalog(store), accountId),
        );
      },
    ),
    flaggedConversationIds: Effect.fn("MailStoreReal.flaggedConversationIds")(function* (scope) {
      yield* checkScope(yield* database.use(readCatalog), scope);
      return yield* database.use((store) =>
        flaggedConversationIds(store, readCatalog(store), scope).map((id) =>
          ConversationId.make(String(id)),
        ),
      );
    }),
    conversationsByIds: Effect.fn("MailStoreReal.conversationsByIds")(function* (
      scope,
      conversationIds,
      options = {},
    ) {
      yield* checkScope(yield* database.use(readCatalog), scope);
      const rowIds = conversationIds
        .map(Number)
        .filter((conversationId) => Number.isInteger(conversationId));
      const listOptions = {
        ...(options.settledBefore === undefined
          ? {}
          : { settledBefore: unixSecondsOf(options.settledBefore) }),
        settledWithoutInbox: options.settledWithoutInbox === true,
      };
      return yield* database.use((store) =>
        conversationsByIds(store, readCatalog(store), scope, rowIds, listOptions),
      );
    }),
    conversationIdsForKeys: Effect.fn("MailStoreReal.conversationIdsForKeys")(function* (groups) {
      return yield* database.use((store) =>
        groups.map((keys) => {
          for (const key of keys.slice(0, MAX_KEYS_TRIED)) {
            const rows = visibleRowsByKey(store, key);
            if (rows.length === 0) continue;
            const found = new Set(rows.map((row) => numberColumn(row, "conversationId")));
            return [...found].map((id) => ConversationId.make(String(id)));
          }
          return [];
        }),
      );
    }),
    searchIndexStatus: indexer.status,
    getMessageDetail,
    getAttachment,
    findMessagesByKey: Effect.fn("MailStoreReal.findMessagesByKey")(function* (key) {
      return yield* database.use((store) => {
        const catalog = readCatalog(store);
        return visibleRowsByKey(store, key).map((row) => toSummary(row, catalog));
      });
    }),
    findImportedMailboxPath: Effect.fn("MailStoreReal.findImportedMailboxPath")(
      function* (mailboxName) {
        return yield* database.use((store) => {
          const imported = readCatalog(store).mailboxes.find(
            (mailbox) =>
              isImportedMailbox(mailbox, mailboxName) &&
              store
                .statement(
                  "SELECT 1 AS found FROM messages WHERE mailbox = ? AND deleted = 0 LIMIT 1",
                )
                .get(mailbox.rowId) !== undefined,
          );
          return imported === undefined ? Option.none() : Option.some(imported.path);
        });
      },
    ),
    configuredArchivePath: Effect.fn("MailStoreReal.configuredArchivePath")(function* (accountId) {
      return yield* database
        .use((store) => {
          const value = readRoleHints(store.location.versionRoot, [accountId])
            .get(accountId)
            ?.behaviours.get("archive");
          if (value === undefined || value.includes("\\")) return null;
          return value;
        })
        .pipe(Effect.orElseSucceed(() => null));
    }),
    resolveMessages: Effect.fn("MailStoreReal.resolveMessages")(function* (refs) {
      return yield* database.use((store) => {
        const catalog = readCatalog(store);
        return refs.map((ref) => {
          const row = findRow(store, ref);
          return row === null ? Option.none() : Option.some(toSummary(row, catalog));
        });
      });
    }),
  });
});

export const layer = Layer.effect(MailStore.MailStore, make);
