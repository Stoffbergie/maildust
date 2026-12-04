// @effect-diagnostics nodeBuiltinImport:off -- A standalone script that owns its child server process.
// @effect-diagnostics globalConsole:off -- The script reports to its terminal.
// @effect-diagnostics globalFetch:off globalTimers:off globalDate:off -- Readiness polling runs before any Effect runtime, and snooze times are set from the wall clock the server reads.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import {
  AccountId,
  MAIL_METHODS,
  MailboxId,
  MailRpcGroup,
  MessageCursor,
  MessageId,
  MessageKey,
  SendId,
  MAX_ACTION_MESSAGES,
  SENDER_ICON_PATH,
  type ConversationPage,
  type ListScope,
  type Mailbox,
  type MessageRef,
  type ConversationSummary,
  type MailChange,
  type MessageSummary,
  type SendStatus,
  type UnsubscribeOutcome,
} from "@maildust/contracts";
import { makeSocketUrl } from "@maildust/shared/connectionUrl";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

interface CheckResult {
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

const results: Array<CheckResult> = [];

function check(label: string, passed: boolean, detail = ""): void {
  results.push({ label, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${label}${detail === "" ? "" : `  (${detail})`}`);
}

function skip(label: string, why: string): void {
  console.log(`SKIP  ${label}  (${why})`);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(origin: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${origin}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The server did not become healthy.");
}

/** Resolves with the HTTP status a WebSocket upgrade gets, without completing the handshake. */
function upgradeStatus(port: number, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = NodeNet.connect(port, "127.0.0.1", () => {
      socket.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          `Sec-WebSocket-Key: ${NodeCrypto.randomBytes(16).toString("base64")}`,
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.once("data", (chunk) => {
      const statusLine = chunk.toString("latin1").split("\r\n")[0] ?? "";
      socket.destroy();
      resolve(Number(statusLine.split(" ")[1]));
    });
    socket.once("error", reject);
  });
}

const timed = Effect.fn("probe.timed")(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const started = performance.now();
  const value = yield* effect;
  return { value, ms: performance.now() - started };
});

const makeClientLayer = (socketUrl: string) =>
  Layer.effect(RpcClient.Protocol, RpcClient.makeProtocolSocket()).pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(socketUrl).pipe(
          Layer.provide(Socket.layerWebSocketConstructorGlobal),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

type MailClient = RpcClient.FromGroup<typeof MailRpcGroup, RpcClientError.RpcClientError>;

const sortedNewestFirst = (messages: ReadonlyArray<MessageSummary>) =>
  messages.every(
    (message, index, all) =>
      index === 0 || (all[index - 1] as MessageSummary).receivedAt >= message.receivedAt,
  );

/** When an inbox row sorts: when it came back from a snooze, else its newest message. */
const inboxSortTime = (row: ConversationSummary) =>
  Date.parse(
    row.snooze !== undefined && row.snooze._tag !== "snoozed"
      ? row.snooze.wakeAt
      : row.latest.receivedAt,
  );

/** Flagged conversations first, newest first, then the rest by received or wake time. */
const inboxOrdered = (rows: ReadonlyArray<ConversationSummary>) => {
  const firstOrdinary = rows.findIndex((row) => !row.isFlagged);
  const split = firstOrdinary === -1 ? rows.length : firstOrdinary;
  const flagged = rows.slice(0, split);
  const ordinary = rows.slice(split);
  const descending = (times: ReadonlyArray<number>) =>
    times.every((time, index) => index === 0 || (times[index - 1] as number) >= time);
  return (
    ordinary.every((row) => !row.isFlagged) &&
    descending(flagged.map(inboxSortTime)) &&
    descending(ordinary.map(inboxSortTime))
  );
};

/** Everything that only reads, run against either store. Returns what the write checks need. */
const exerciseReads = Effect.fn("probe.exerciseReads")(function* (
  client: MailClient,
  mode: ProbeMode,
) {
  const status = yield* client[MAIL_METHODS.engineGetStatus]({});
  check("engine.getStatus", status.store._tag === "readable", `store ${status.store._tag}`);
  check(
    "engine.getStatus reports the mode",
    status.mode === (mode === "readonly" ? "readOnly" : "live"),
    status.mode,
  );
  check(
    "engine.getStatus reports search index progress",
    status.searchIndex.total >= status.searchIndex.indexed,
    `${status.searchIndex.state}, ${status.searchIndex.indexed} of ${status.searchIndex.total}`,
  );
  check(
    "engine.getStatus reports Automation access",
    mode === "readonly" ? status.automation === "unknown" : status.automation === "allowed",
    status.automation,
  );

  const firstStatus = yield* client[MAIL_METHODS.engineSubscribeStatus]({}).pipe(
    Stream.take(1),
    Stream.runCollect,
  );
  check("engine.subscribeStatus emits the current status", firstStatus.length === 1);

  const accounts = yield* timed(client[MAIL_METHODS.accountsList]({}));
  check(
    "accounts.list",
    accounts.value.length > 0,
    `${accounts.value.length} accounts, ${accounts.ms.toFixed(1)} ms`,
  );
  const sendable = accounts.value.filter(
    (account) => account.kind !== "local" && account.identities.length > 0,
  );
  const named = sendable.filter((account) =>
    account.identities.every((identity) => identity.name !== null),
  );
  check(
    "accounts.list gives sending identities a sender name",
    mode === "fake" ? named.length > 0 : named.length === sendable.length,
    `${named.length} of ${sendable.length} named; kinds ${[...new Set(accounts.value.map((account) => account.kind))].join(", ")}`,
  );
  const identities = sendable.flatMap((account) => account.identities);
  const loginNames = identities.filter((identity) => /\.onmicrosoft\.com$/i.test(identity.address));
  const iCloudOutsiders = accounts.value
    .filter((account) => mode === "readonly" && account.kind === "icloud")
    .flatMap((account) => account.identities)
    .filter((identity) => !/@(icloud|me|mac)\.com$/i.test(identity.address));
  const repeated = sendable.filter(
    (account) =>
      new Set(account.identities.map((identity) => identity.address.toLowerCase())).size !==
      account.identities.length,
  );
  check(
    "accounts.list offers only addresses Mail sends from",
    loginNames.length === 0 && iCloudOutsiders.length === 0 && repeated.length === 0,
    `${identities.length} identities; ${loginNames.length} tenant logins, ${iCloudOutsiders.length} non-iCloud on iCloud, ${repeated.length} accounts repeating one`,
  );

  const mailboxes = yield* timed(client[MAIL_METHODS.mailboxesList]({}));
  const inboxes = mailboxes.value.filter((mailbox) => mailbox.role === "inbox");
  check(
    "mailboxes.list",
    inboxes.length > 0,
    `${mailboxes.value.length} mailboxes, ${mailboxes.ms.toFixed(1)} ms`,
  );

  const gmail = accounts.value.filter((account) => account.kind === "gmail");
  for (const account of gmail) {
    const own = mailboxes.value.filter((mailbox) => mailbox.accountId === account.id);
    const roles = ["inbox", "archive", "trash", "sent"] as const;
    const missing = roles.filter(
      (role) => own.filter((mailbox) => mailbox.role === role).length !== 1,
    );
    check(
      "a Gmail account has exactly one Inbox, All Mail, Trash and Sent",
      missing.length === 0,
      missing.length === 0 ? `${own.length} mailboxes` : `roles off: ${missing.join(", ")}`,
    );
  }

  const counts = yield* timed(client[MAIL_METHODS.messagesCounts]({}));
  check(
    "messages.counts",
    counts.value.flagged >= 0 && counts.value.unread >= 0,
    `flagged ${counts.value.flagged}, unread ${counts.value.unread}, ${counts.ms.toFixed(1)} ms`,
  );

  const changes: Array<MailChange> = [];
  const changeFiber = yield* client[MAIL_METHODS.changesSubscribe]({}).pipe(
    Stream.runForEach((change) => Effect.sync(() => changes.push(change))),
    Effect.forkChild,
  );

  const unified = yield* timed(
    client[MAIL_METHODS.messagesList]({ scope: { _tag: "unifiedInbox" }, limit: 50 }),
  );
  check(
    "messages.list unified inbox",
    unified.value.messages.length === 50 && unified.value.nextCursor !== null,
    `${unified.value.messages.length} rows, ${unified.ms.toFixed(1)} ms`,
  );
  check("messages.list is newest first", sortedNewestFirst(unified.value.messages));
  const gmailIds = new Set(gmail.map((account) => account.id));
  const gmailInboxRows = unified.value.messages.filter((message) =>
    gmailIds.has(message.accountId),
  );
  if (gmailInboxRows.length > 0) {
    const inboxIds = new Set(inboxes.map((mailbox) => mailbox.id));
    check(
      "a Gmail inbox row is stored in All Mail and labelled Inbox",
      gmailInboxRows.every(
        (message) =>
          !inboxIds.has(message.mailboxId) && message.labels.some((label) => inboxIds.has(label)),
      ),
      `${gmailInboxRows.length} Gmail rows`,
    );
  } else {
    skip("a Gmail inbox row is stored in All Mail and labelled Inbox", "no Gmail rows on page one");
  }

  const largest = [...mailboxes.value].sort((left, right) => right.totalCount - left.totalCount)[0];
  if (largest !== undefined) {
    const big = yield* timed(
      client[MAIL_METHODS.messagesList]({
        scope: { _tag: "mailbox", mailboxId: largest.id },
        limit: 200,
      }),
    );
    let deep = big.value;
    let pages = 1;
    const deepStarted = performance.now();
    while (deep.nextCursor !== null && pages < 10) {
      deep = yield* client[MAIL_METHODS.messagesList]({
        scope: { _tag: "mailbox", mailboxId: largest.id },
        cursor: deep.nextCursor,
        limit: 200,
      });
      pages += 1;
    }
    check(
      "messages.list pages through the largest mailbox",
      big.value.messages.length > 0 && sortedNewestFirst(big.value.messages),
      `${largest.totalCount} messages; first page ${big.ms.toFixed(1)} ms, ${pages} pages in ${(performance.now() - deepStarted).toFixed(0)} ms`,
    );
  }

  if (unified.value.nextCursor !== null) {
    const second = yield* client[MAIL_METHODS.messagesList]({
      scope: { _tag: "unifiedInbox" },
      cursor: unified.value.nextCursor,
      limit: 50,
    });
    const firstIds = new Set(unified.value.messages.map((message) => message.id));
    check(
      "messages.list second page follows the cursor",
      second.messages.length > 0 && second.messages.every((message) => !firstIds.has(message.id)),
      `${second.messages.length} rows`,
    );
  }

  const inbox = inboxes[0];
  if (inbox !== undefined) {
    const mailboxPage = yield* client[MAIL_METHODS.messagesList]({
      scope: { _tag: "mailbox", mailboxId: inbox.id },
    });
    check(
      "messages.list one mailbox",
      mailboxPage.messages.every(
        (message) => message.mailboxId === inbox.id || message.labels.includes(inbox.id),
      ),
      `${mailboxPage.messages.length} rows`,
    );
  }

  const flagged = yield* client[MAIL_METHODS.messagesList]({ scope: { _tag: "flagged" } });
  check(
    "messages.list flagged",
    flagged.messages.every((message) => message.isFlagged),
    `${flagged.messages.length} rows`,
  );

  const unread = yield* client[MAIL_METHODS.messagesList]({ scope: { _tag: "unread" } });
  check(
    "messages.list unread",
    unread.messages.every((message) => !message.isRead),
    `${unread.messages.length} rows`,
  );

  const inboxIds = new Set(inboxes.map((mailbox) => mailbox.id));
  const inUnifiedInbox = (member: ConversationSummary["members"][number]) =>
    inboxIds.has(member.mailboxId) || member.labels.some((label) => inboxIds.has(label));
  const conversations = yield* timed(
    client[MAIL_METHODS.conversationsList]({ scope: { _tag: "unifiedInbox" }, limit: 100 }),
  );
  const conversationRows = conversations.value.conversations;
  check(
    "conversations.list unified inbox, flagged first then newest first",
    conversationRows.length > 0 && inboxOrdered(conversationRows),
    `${conversationRows.length} conversations, ${conversations.ms.toFixed(1)} ms`,
  );
  check(
    "conversations.list gives each conversation one row, built from its messages in scope or, flagged and settled, in Settled",
    new Set(conversationRows.map((row) => row.conversationId)).size === conversationRows.length &&
      conversationRows.every(
        (row) =>
          row.members[0]?.id === row.latest.id &&
          (row.members.every(inUnifiedInbox) || row.isFlagged) &&
          row.messageCount >= row.members.length &&
          row.unreadCount === row.members.filter((member) => !member.isRead).length,
      ),
    `${conversationRows.reduce((total, row) => total + row.messageCount, 0)} messages in ${conversationRows.length} rows`,
  );
  if (conversations.value.nextCursor !== null) {
    const nextConversations = yield* client[MAIL_METHODS.conversationsList]({
      scope: { _tag: "unifiedInbox" },
      cursor: conversations.value.nextCursor,
      limit: 100,
    });
    const firstConversationIds = new Set(conversationRows.map((row) => row.conversationId));
    check(
      "conversations.list second page holds no conversation from the first",
      nextConversations.conversations.length > 0 &&
        nextConversations.conversations.every(
          (row) => !firstConversationIds.has(row.conversationId),
        ),
      `${nextConversations.conversations.length} rows`,
    );
  }
  const largestForConversations = [...mailboxes.value].sort(
    (left, right) => right.totalCount - left.totalCount,
  )[0];
  if (largestForConversations !== undefined) {
    const scope = { _tag: "mailbox", mailboxId: largestForConversations.id } as const;
    const firstPage = yield* timed(client[MAIL_METHODS.conversationsList]({ scope, limit: 200 }));
    const seen = new Set(firstPage.value.conversations.map((row) => row.conversationId));
    let page = firstPage.value;
    let pages = 1;
    let repeats = 0;
    const started = performance.now();
    while (page.nextCursor !== null && pages < 10) {
      page = yield* client[MAIL_METHODS.conversationsList]({
        scope,
        cursor: page.nextCursor,
        limit: 200,
      });
      for (const row of page.conversations) {
        if (seen.has(row.conversationId)) repeats += 1;
        seen.add(row.conversationId);
      }
      pages += 1;
    }
    check(
      "conversations.list pages through the largest mailbox without repeating a conversation",
      firstPage.value.conversations.length > 0 && repeats === 0,
      `${largestForConversations.totalCount} messages; first page ${firstPage.ms.toFixed(1)} ms, ${pages} pages, ${seen.size} conversations in ${(performance.now() - started).toFixed(0)} ms`,
    );
  }
  const sentIds = new Set(
    mailboxes.value.filter((mailbox) => mailbox.role === "sent").map((mailbox) => mailbox.id),
  );
  const sentPlace = yield* timed(
    client[MAIL_METHODS.conversationsList]({ scope: { _tag: "place", role: "sent" }, limit: 50 }),
  );
  check(
    "conversations.list a place across accounts",
    sentPlace.value.conversations.every((row) =>
      row.members.every(
        (member) =>
          sentIds.has(member.mailboxId) || member.labels.some((label) => sentIds.has(label)),
      ),
    ),
    `${sentPlace.value.conversations.length} Sent rows, ${sentPlace.ms.toFixed(1)} ms`,
  );
  const placeAccount = sendable[0];
  if (placeAccount !== undefined) {
    const accountInbox = yield* client[MAIL_METHODS.conversationsList]({
      scope: { _tag: "place", role: "inbox", accountId: placeAccount.id },
      limit: 50,
    });
    check(
      "conversations.list one account's place",
      accountInbox.conversations.every((row) => row.latest.accountId === placeAccount.id),
      `${accountInbox.conversations.length} rows`,
    );
  }
  const conversationQuery = mode === "fake" ? "launch" : "the";
  const searched = yield* timed(
    client[MAIL_METHODS.conversationsSearch]({ query: conversationQuery, limit: 50 }),
  );
  check(
    "conversations.search",
    searched.value.conversations.length > 0,
    `${searched.value.conversations.length} rows, ${searched.ms.toFixed(1)} ms`,
  );
  const withAttachments = yield* timed(
    client[MAIL_METHODS.conversationsSearch]({
      query: conversationQuery,
      filters: { hasAttachment: true },
      limit: 50,
    }),
  );
  check(
    "conversations.search narrows to attachments in the store",
    withAttachments.value.conversations.every((row) => row.hasAttachments),
    `${withAttachments.value.conversations.length} rows, ${withAttachments.ms.toFixed(1)} ms`,
  );
  const firstSender = searched.value.conversations[0]?.latest.from.address;
  if (firstSender !== undefined) {
    const bySender = yield* timed(
      client[MAIL_METHODS.conversationsSearch]({
        query: conversationQuery,
        filters: { senders: [firstSender] },
        limit: 50,
      }),
    );
    check(
      "conversations.search narrows to a sender in the store",
      bySender.value.conversations.length > 0 &&
        bySender.value.conversations.every((row) =>
          row.participants.every((participant) => participant.address === firstSender),
        ),
      `${bySender.value.conversations.length} rows, ${bySender.ms.toFixed(1)} ms`,
    );
  }
  if (placeAccount !== undefined) {
    const byAccount = yield* client[MAIL_METHODS.conversationsSearch]({
      query: conversationQuery,
      filters: { accountId: placeAccount.id, hasAttachment: true },
      limit: 50,
    });
    check(
      "conversations.search stacks an account with other filters",
      byAccount.conversations.every(
        (row) => row.latest.accountId === placeAccount.id && row.hasAttachments,
      ),
      `${byAccount.conversations.length} rows`,
    );
  }

  const badCursor = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "unifiedInbox" },
    cursor: MessageCursor.make("not-a-cursor"),
  }).pipe(Effect.flip);
  check("messages.list rejects a bad cursor", badCursor._tag === "InvalidCursorError");

  const searchWord = mode === "fake" ? "launch" : "the";
  const search = yield* timed(client[MAIL_METHODS.messagesSearch]({ query: searchWord }));
  check(
    "messages.search",
    search.value.messages.length > 0,
    `${search.value.messages.length} rows, ${search.ms.toFixed(1)} ms`,
  );
  const bodySearch = yield* timed(
    client[MAIL_METHODS.messagesSearch]({ query: searchWord, fields: ["body"] }),
  );
  check(
    "messages.search in bodies",
    bodySearch.value.messages.length > 0,
    `${bodySearch.value.messages.length} rows, ${bodySearch.ms.toFixed(1)} ms`,
  );
  const senderSearch = yield* client[MAIL_METHODS.messagesSearch]({
    query: mode === "fake" ? "example.net" : ".com",
    fields: ["sender"],
  });
  check(
    "messages.search by sender",
    senderSearch.messages.length > 0,
    `${senderSearch.messages.length} rows`,
  );

  const target =
    unified.value.messages.find((message) => !message.isRead) ?? unified.value.messages[0];
  if (target === undefined) return yield* Effect.die("No messages to probe.");
  const ref = { id: target.id, key: target.key, mailboxId: target.mailboxId };

  const conversation = yield* client[MAIL_METHODS.messagesConversation]({
    conversationId: target.conversationId,
  });
  check(
    "messages.conversation",
    conversation.messages.some((message) => message.id === target.id),
    `${conversation.messages.length} messages`,
  );

  const detail = yield* timed(client[MAIL_METHODS.messagesDetail]({ message: ref }));
  check(
    "messages.detail",
    detail.value.summary.id === target.id &&
      (!detail.value.body.isDownloaded ||
        detail.value.body.html !== null ||
        detail.value.body.text !== null),
    `${detail.ms.toFixed(1)} ms, ${detail.value.attachments.length} attachments`,
  );

  let remoteRef: typeof ref | null = null;
  const remoteSource = /(src|background)\s*=\s*"https?:|url\("https?:/i;
  let notDownloaded = 0;
  let slowest = 0;
  let largestHtml = 0;
  for (const message of unified.value.messages) {
    const messageRef = { id: message.id, key: message.key, mailboxId: message.mailboxId };
    const timedDetail = yield* timed(
      client[MAIL_METHODS.messagesDetail]({ message: messageRef }).pipe(Effect.option),
    );
    slowest = Math.max(slowest, timedDetail.ms);
    if (timedDetail.value._tag === "None") continue;
    const body = timedDetail.value.value.body;
    largestHtml = Math.max(largestHtml, body.html?.length ?? 0);
    if (!body.isDownloaded) notDownloaded += 1;
    if (remoteRef === null && remoteSource.test(body.html ?? "")) remoteRef = messageRef;
  }
  check(
    "messages.detail on every unified row",
    true,
    `slowest ${slowest.toFixed(1)} ms, largest HTML ${(largestHtml / 1024).toFixed(0)} KB, ${notDownloaded} without a body yet`,
  );
  if (remoteRef === null) {
    skip("messages.detail keeps remote content, and nothing that runs", "no unified row loads any");
  } else {
    const remote = yield* client[MAIL_METHODS.messagesDetail]({ message: remoteRef });
    check(
      "messages.detail keeps remote content, and nothing that runs",
      remoteSource.test(remote.body.html ?? "") &&
        !/<script|\son[a-z]+\s*=/i.test(remote.body.html ?? ""),
    );
  }

  const missing = yield* client[MAIL_METHODS.messagesDetail]({
    message: { ...ref, id: MessageId.make("1"), key: MessageKey.make("<missing@example.invalid>") },
  }).pipe(Effect.flip);
  check("messages.detail reports a missing message", missing._tag === "MessageNotFoundError");

  const withAttachment = (yield* client[MAIL_METHODS.messagesSearch]({
    query: "a",
    fields: ["body"],
    limit: 200,
  })).messages.filter((message) => message.hasAttachments);
  let attachmentFetched = false;
  let attachmentNotDownloaded = false;
  for (const message of withAttachment) {
    const messageRef = { id: message.id, key: message.key, mailboxId: message.mailboxId };
    const messageDetail = yield* client[MAIL_METHODS.messagesDetail]({ message: messageRef });
    for (const attachment of messageDetail.attachments) {
      const result = yield* client[MAIL_METHODS.messagesAttachment]({
        message: messageRef,
        attachmentId: attachment.id,
      }).pipe(Effect.result);
      if (result._tag === "Success") {
        attachmentFetched ||= result.success.data.byteLength === attachment.size;
      } else if (result.failure._tag === "AttachmentNotDownloadedError") {
        attachmentNotDownloaded = true;
      }
    }
    if (attachmentFetched && attachmentNotDownloaded) break;
  }
  if (mode === "fake" || attachmentFetched) {
    check("messages.attachment returns the bytes", attachmentFetched);
  } else {
    skip("messages.attachment returns the bytes", "no downloaded attachment among the matches");
  }
  if (mode === "fake" || attachmentNotDownloaded) {
    check("messages.attachment reports one not downloaded yet", attachmentNotDownloaded);
  } else {
    skip(
      "messages.attachment reports one not downloaded yet",
      "every matched attachment is downloaded",
    );
  }

  yield* exerciseIdentityHistory(client, accounts.value, unified.value.messages);
  yield* exercisePeople(client, accounts.value, unified.value.messages);
  const signatures = yield* timed(client[MAIL_METHODS.signaturesList]({}));
  const accountIds = new Set(accounts.value.map((account) => account.id));
  const signatureIds = new Set(signatures.value.signatures.map((signature) => signature.id));
  check(
    "signatures.list maps Mail's signatures to known accounts",
    signatures.value.accounts.every(
      (entry) =>
        accountIds.has(entry.accountId) &&
        (entry.selectedId === null || signatureIds.has(entry.selectedId)),
    ) && signatures.value.signatures.every((signature) => !/<script/i.test(signature.html)),
    `${signatures.value.signatures.length} signatures, ${signatures.value.accounts.filter((entry) => entry.selectedId !== null).length} accounts with one, ${signatures.ms.toFixed(1)} ms`,
  );
  yield* exerciseUnsubscribeOffers(client, unified.value.messages);
  yield* exerciseInvites(client, mode);

  return { accounts: accounts.value, inbox, ref, changes, changeFiber };
});

function percentile(sorted: ReadonlyArray<number>, share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
}

/** Identity history answers for every sender on the first page, fast enough per keystroke. */
const exerciseIdentityHistory = Effect.fn("probe.exerciseIdentityHistory")(function* (
  client: MailClient,
  accounts: ReadonlyArray<{ readonly identities: ReadonlyArray<{ readonly address: string }> }>,
  messages: ReadonlyArray<MessageSummary>,
) {
  const senders = [...new Set(messages.map((message) => message.from.address.toLowerCase()))];
  const first = yield* timed(client[MAIL_METHODS.identityHistory]({ addresses: senders }));
  const own = new Set(
    accounts.flatMap((account) =>
      account.identities.map((identity) => identity.address.toLowerCase()),
    ),
  );
  const withHistory = first.value.correspondents.filter((entry) => entry.identities.length > 0);
  check(
    "identity.history answers for every address asked",
    first.value.correspondents.length === senders.length &&
      first.value.correspondents.every((entry, index) => entry.address === senders[index]),
    `${senders.length} senders, ${withHistory.length} with history, first call ${first.ms.toFixed(1)} ms`,
  );
  check(
    "identity.history names only the user's own addresses",
    withHistory.every((entry) =>
      entry.identities.every((usage) => usage.sentCount + usage.receivedCount > 0),
    ) && withHistory.some((entry) => entry.identities.some((usage) => own.has(usage.address))),
  );
  const single: Array<number> = [];
  for (const sender of [...senders, ...senders, ...senders]) {
    const one = yield* timed(client[MAIL_METHODS.identityHistory]({ addresses: [sender] }));
    single.push(one.ms);
  }
  single.sort((left, right) => left - right);
  check(
    "identity.history is fast enough for every keystroke",
    percentile(single, 0.95) < 10,
    `one address over the socket: p50 ${percentile(single, 0.5).toFixed(2)} ms, p95 ${percentile(single, 0.95).toFixed(2)} ms, max ${(single.at(-1) ?? 0).toFixed(2)} ms`,
  );
});

/** Recipient search, usual companions and greetings, from the same history, per keystroke. */
const exercisePeople = Effect.fn("probe.exercisePeople")(function* (
  client: MailClient,
  accounts: ReadonlyArray<{ readonly identities: ReadonlyArray<{ readonly address: string }> }>,
  messages: ReadonlyArray<MessageSummary>,
) {
  const own = new Set(
    accounts.flatMap((account) =>
      account.identities.map((identity) => identity.address.toLowerCase()),
    ),
  );
  const prefixes = [
    ...new Set(
      messages.flatMap((message) => {
        const word = (message.from.name ?? message.from.address).toLowerCase();
        return [word.slice(0, 1), word.slice(0, 2), word.slice(0, 3)];
      }),
    ),
  ].filter((prefix) => prefix.trim() !== "");
  const timings: Array<number> = [];
  let ranked = true;
  let found = 0;
  for (const query of prefixes) {
    const result = yield* timed(client[MAIL_METHODS.peopleSearch]({ query }));
    timings.push(result.ms);
    found += result.value.people.length;
    ranked &&= result.value.people.every(
      (person, index, all) =>
        index === 0 || (all[index - 1] as typeof person).sentCount > 0 || person.sentCount === 0,
    );
  }
  timings.sort((left, right) => left - right);
  check(
    "people.search ranks people the user writes to first, per keystroke",
    ranked && found > 0 && percentile(timings, 0.95) < 15,
    `${prefixes.length} queries, p50 ${percentile(timings, 0.5).toFixed(2)} ms, p95 ${percentile(timings, 0.95).toFixed(2)} ms`,
  );
  const correspondents = [
    ...new Set(
      messages
        .map((message) => message.from.address.toLowerCase())
        .filter((address) => !own.has(address)),
    ),
  ];
  let suggested = 0;
  let clean = true;
  let greeted = 0;
  let greetingsWellFormed = true;
  for (const address of correspondents) {
    const companions = yield* client[MAIL_METHODS.peopleUsuallyIncluded]({ recipients: [address] });
    suggested += companions.people.length;
    clean &&= companions.people.every(
      (person) => person.address !== address && !own.has(person.address) && person.together >= 2,
    );
    const greeting = yield* client[MAIL_METHODS.peopleGreeting]({
      to: [{ name: null, address }],
    });
    if (greeting.greeting !== null) {
      greeted += 1;
      greetingsWellFormed &&= /^\p{L}[^\n]{0,60}[,!]$/u.test(greeting.greeting.text);
    }
  }
  check(
    "people.usuallyIncluded never offers the recipient or the user back",
    clean,
    `${suggested} suggestions for ${correspondents.length} senders`,
  );
  check(
    "people.greeting answers a single greeting line or nothing",
    greetingsWellFormed,
    `${greeted} of ${correspondents.length} senders have one`,
  );
});

/** Rows flagged as invites carry a readable invite whose part holds a calendar. */
const exerciseInvites = Effect.fn("probe.exerciseInvites")(function* (
  client: MailClient,
  mode: ProbeMode,
) {
  const page = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "unifiedInbox" },
    limit: 200,
  });
  const flagged = page.messages.filter((message) => message.hasInvite === true);
  if (flagged.length === 0) {
    if (mode === "fake") check("messages.list flags invites", false, "no row has an invite");
    else skip("messages.detail reads calendar invites", "no invite among the newest 200 rows");
    return;
  }
  const methods = new Set<string>();
  let read = 0;
  let wellFormed = true;
  let holdsCalendar = true;
  let ownerMarked = false;
  for (const message of flagged) {
    const messageRef = { id: message.id, key: message.key, mailboxId: message.mailboxId };
    const detail = yield* client[MAIL_METHODS.messagesDetail]({ message: messageRef });
    const invite = detail.invite;
    if (invite === undefined) continue;
    read += 1;
    methods.add(invite.method);
    ownerMarked ||= invite.attendees.some((attendee) => attendee.isOwner);
    let startIsTime = invite.method === "cancel" || invite.method === "reply";
    if (invite.start !== null && invite.allDay) {
      startIsTime = /^\d{4}-\d{2}-\d{2}$/.test(invite.start);
    }
    if (invite.start !== null && !invite.allDay) {
      startIsTime = !Number.isNaN(Date.parse(invite.start));
    }
    wellFormed &&= startIsTime && invite.attachmentIds.includes(invite.attachmentId);
    const part = yield* client[MAIL_METHODS.messagesAttachment]({
      message: messageRef,
      attachmentId: invite.attachmentId,
    });
    holdsCalendar &&= new TextDecoder().decode(part.data).includes("BEGIN:VCALENDAR");
  }
  const detailText = `${read} of ${flagged.length} flagged rows, ${[...methods].join(", ")}`;
  if (mode === "fake") {
    check(
      "messages.detail reads a request, a cancellation and a reply",
      read === flagged.length &&
        ["request", "cancel", "reply"].every((method) => methods.has(method)),
      detailText,
    );
    check("messages.detail marks the owner among invitees", ownerMarked);
  } else {
    check("messages.detail reads calendar invites", read > 0, detailText);
  }
  check("an invite's times and parts are well formed", wellFormed);
  check("an invite's part holds a calendar", holdsCalendar);
});

/** Which unified-inbox messages offer an unsubscribe, read from their detail. Nothing is acted on. */
const exerciseUnsubscribeOffers = Effect.fn("probe.exerciseUnsubscribeOffers")(function* (
  client: MailClient,
  messages: ReadonlyArray<MessageSummary>,
) {
  const preferred = new Map<string, number>();
  let offered = 0;
  let wellFormed = true;
  let withQuickActions = 0;
  let quickActionsWellFormed = true;
  let withParcels = 0;
  let parcelsWellFormed = true;
  for (const message of messages) {
    const detail = yield* client[MAIL_METHODS.messagesDetail]({
      message: { id: message.id, key: message.key, mailboxId: message.mailboxId },
    }).pipe(Effect.option);
    if (detail._tag === "None") continue;
    const quick = detail.value.quickActions;
    if (quick !== undefined) {
      withQuickActions += 1;
      quickActionsWellFormed &&=
        (quick.code !== null || quick.action !== null) &&
        (quick.code === null || /^[A-Z0-9-]{4,9}$/.test(quick.code.value)) &&
        (quick.action === null || /^https?:\/\//.test(quick.action.url));
    }
    const parcels = detail.value.parcels;
    if (parcels !== undefined) {
      withParcels += 1;
      parcelsWellFormed &&= parcels.every(
        (parcel) => parcel.url.startsWith("https://") && parcel.url.includes(parcel.number),
      );
    }
    if (detail.value.unsubscribe === undefined) continue;
    const offer = detail.value.unsubscribe;
    offered += 1;
    preferred.set(offer.preferred, (preferred.get(offer.preferred) ?? 0) + 1);
    wellFormed &&= offer.methods[0]?._tag === offer.preferred && offer.listKey !== "";
  }
  check(
    "messages.detail adds codes and main actions only when well formed",
    quickActionsWellFormed,
    `${withQuickActions} of ${messages.length} unified rows`,
  );
  check(
    "messages.detail links tracking numbers to the courier",
    parcelsWellFormed,
    `${withParcels} of ${messages.length} unified rows`,
  );
  check(
    "messages.detail exposes unsubscribe offers",
    offered > 0 && wellFormed,
    `${offered} of ${messages.length} unified rows; preferred ${[...preferred].map(([method, count]) => `${method} ${count}`).join(", ")}`,
  );
});

/** Actions and sends that must all be refused, with nothing reaching Mail. */
const exerciseReadOnlyWrites = Effect.fn("probe.exerciseReadOnlyWrites")(function* (
  client: MailClient,
  reads: Effect.Success<ReturnType<typeof exerciseReads>>,
) {
  const { ref, accounts, inbox } = reads;
  const actions = [
    { _tag: "markRead" },
    { _tag: "markUnread" },
    { _tag: "flag" },
    { _tag: "unflag" },
    { _tag: "archive" },
    { _tag: "trash" },
    ...(inbox === undefined ? [] : [{ _tag: "move", mailboxId: inbox.id } as const]),
  ] as const;
  for (const action of actions) {
    const refused = yield* client[MAIL_METHODS.messagesAct]({ action, messages: [ref] }).pipe(
      Effect.flip,
    );
    check(
      `messages.act ${action._tag} is refused read-only`,
      refused._tag === "MailControllerUnavailableError" && refused.reason === "readOnly",
    );
  }
  const account = accounts.find((candidate) => candidate.identities.length > 0);
  if (account !== undefined) {
    const refusedSend = yield* client[MAIL_METHODS.sendSubmit]({
      sendId: SendId.make(NodeCrypto.randomUUID()),
      draft: {
        accountId: account.id,
        fromAddress: account.identities[0]?.address ?? "",
        to: [{ name: null, address: "probe@example.invalid" }],
        cc: [],
        bcc: [],
        subject: "Probe",
        html: null,
        text: "Probe",
        attachments: [],
        replyContext: null,
      },
    }).pipe(Effect.flip);
    check(
      "send.submit is refused read-only",
      refusedSend._tag === "MailControllerUnavailableError" && refusedSend.reason === "readOnly",
    );
  }
  const refusedUnsubscribe = yield* client[MAIL_METHODS.unsubscribeRun]({
    message: ref,
    canRunPage: true,
  }).pipe(Effect.flip);
  check(
    "unsubscribe.run is refused read-only",
    refusedUnsubscribe._tag === "MailControllerUnavailableError" &&
      refusedUnsubscribe.reason === "readOnly",
  );
  const refusedShow = yield* client[MAIL_METHODS.engineShowMail]({}).pipe(Effect.flip);
  check("engine.showMail is refused read-only", refusedShow.reason === "readOnly");
  const status = yield* client[MAIL_METHODS.engineGetStatus]({});
  const startMail = yield* client[MAIL_METHODS.engineStartMail]({}).pipe(Effect.result);
  if (status.mail.running) {
    check("engine.startMail does nothing while Mail runs", startMail._tag === "Success");
  } else {
    check(
      "engine.startMail is refused read-only",
      startMail._tag === "Failure" && startMail.failure.reason === "readOnly",
    );
  }
  yield* Effect.sleep("1 second");
  yield* Fiber.interrupt(reads.changeFiber);
  check("changes.subscribe starts with synced", reads.changes[0]?._tag === "synced");
});

/** Actions, sends and the change stream against the fake mailbox. */
const exerciseFakeWrites = Effect.fn("probe.exerciseFakeWrites")(function* (
  client: MailClient,
  reads: Effect.Success<ReturnType<typeof exerciseReads>>,
) {
  const { ref, accounts, inbox, changes, changeFiber } = reads;
  const shown = yield* client[MAIL_METHODS.engineShowMail]({}).pipe(Effect.result);
  check("engine.showMail answers with the status", shown._tag === "Success");
  const unified = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "unifiedInbox" },
    limit: 50,
  });

  const markRead = yield* timed(
    client[MAIL_METHODS.messagesAct]({ action: { _tag: "markRead" }, messages: [ref] }),
  );
  const markReadOutcome = markRead.value.outcomes[0];
  check(
    "messages.act markRead",
    markReadOutcome?._tag === "applied" && markReadOutcome.message?.isRead === true,
    `${markRead.ms.toFixed(1)} ms`,
  );

  const flag = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "flag" },
    messages: [ref],
  });
  const flagOutcome = flag.outcomes[0];
  check(
    "messages.act flag",
    flagOutcome?._tag === "applied" && flagOutcome.message?.isFlagged === true,
  );

  const unflag = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "unflag" },
    messages: [ref],
  });
  check("messages.act unflag", unflag.outcomes[0]?._tag === "applied");

  const markUnread = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "markUnread" },
    messages: [ref],
  });
  check("messages.act markUnread", markUnread.outcomes[0]?._tag === "applied");

  const archive = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "archive" },
    messages: [ref],
  });
  const archiveOutcome = archive.outcomes[0];
  const archived = archiveOutcome?._tag === "applied" ? archiveOutcome.message : null;
  check(
    "messages.act archive moves the message and gives it a new id",
    archived !== null &&
      archived !== undefined &&
      archived.id !== ref.id &&
      archived.key === ref.key,
  );

  const staleDetail = yield* client[MAIL_METHODS.messagesDetail]({ message: ref });
  check("messages.detail finds a moved message by its key", staleDetail.summary.key === ref.key);

  if (archived !== null && archived !== undefined) {
    const archivedRef = { id: archived.id, key: archived.key, mailboxId: archived.mailboxId };
    const trash = yield* client[MAIL_METHODS.messagesAct]({
      action: { _tag: "trash" },
      messages: [archivedRef],
    });
    const trashOutcome = trash.outcomes[0];
    check("messages.act trash", trashOutcome?._tag === "applied");
    const trashed = trashOutcome?._tag === "applied" ? trashOutcome.message : null;
    if (inbox !== undefined && trashed !== null && trashed !== undefined) {
      const back = yield* client[MAIL_METHODS.messagesAct]({
        action: { _tag: "move", mailboxId: inbox.id },
        messages: [{ id: trashed.id, key: trashed.key, mailboxId: trashed.mailboxId }],
      });
      check("messages.act move", back.outcomes[0]?._tag === "applied");
    }
  }

  const missingMove = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "move", mailboxId: MailboxId.make("no-such-mailbox") },
    messages: [ref],
  }).pipe(Effect.flip);
  check(
    "messages.act reports a missing target mailbox",
    missingMove._tag === "MailboxNotFoundError",
  );

  const gmailAccount = accounts.find((candidate) => candidate.kind === "gmail");
  const gmailRow = unified.messages.find(
    (message) => message.accountId === gmailAccount?.id && message.labels.length > 0,
  );
  if (gmailRow === undefined) {
    skip("messages.act archive on Gmail drops the Inbox label", "no Gmail row");
  } else {
    const gmailArchive = yield* client[MAIL_METHODS.messagesAct]({
      action: { _tag: "archive" },
      messages: [{ id: gmailRow.id, key: gmailRow.key, mailboxId: gmailRow.mailboxId }],
    });
    const gmailOutcome = gmailArchive.outcomes[0];
    const gmailArchived = gmailOutcome?._tag === "applied" ? gmailOutcome.message : null;
    check(
      "messages.act archive on Gmail drops the Inbox label",
      gmailArchived !== null &&
        gmailArchived !== undefined &&
        gmailArchived.labels.length === 0 &&
        gmailArchived.id !== gmailRow.id &&
        gmailArchived.key === gmailRow.key,
    );
  }

  const account = accounts[0];
  if (account === undefined) return yield* Effect.die("No account to send from.");
  const sendId = SendId.make(NodeCrypto.randomUUID());
  const draft = {
    accountId: account.id,
    fromAddress: account.identities[0]?.address ?? "",
    to: [{ name: "Probe", address: "probe@example.invalid" }],
    cc: [],
    bcc: [],
    subject: "Probe",
    html: "<p>Probe</p>",
    text: "Probe",
    attachments: [
      { fileName: "probe.txt", mimeType: "text/plain", data: new TextEncoder().encode("probe") },
    ],
    replyContext: null,
  };
  const accepted = yield* client[MAIL_METHODS.sendSubmit]({ sendId, draft });
  check("send.submit accepts a draft", accepted.sendId === sendId, accepted.state._tag);
  const statuses: Array<SendStatus> = [];
  yield* client[MAIL_METHODS.sendSubscribeStatus]({ sendId }).pipe(
    Stream.runForEach((sendStatus) => Effect.sync(() => statuses.push(sendStatus))),
    Effect.timeout("10 seconds"),
  );
  check(
    "send.subscribeStatus says accepted, then ends delivered",
    statuses.some((sendStatus) => sendStatus.state._tag === "accepted") &&
      statuses.at(-1)?.state._tag === "delivered",
    statuses.map((sendStatus) => sendStatus.state._tag).join(" > "),
  );
  const again = yield* client[MAIL_METHODS.sendSubmit]({ sendId, draft });
  check("send.submit with the same id does not send again", again.state._tag === "delivered");

  const noRecipients = yield* client[MAIL_METHODS.sendSubmit]({
    sendId: SendId.make(NodeCrypto.randomUUID()),
    draft: { ...draft, to: [] },
  }).pipe(Effect.flip);
  check(
    "send.submit rejects a draft without recipients",
    noRecipients._tag === "DraftInvalidError" && noRecipients.reason === "noRecipients",
  );

  yield* exerciseFakeUnsubscribe(client);

  const unknownSend = yield* client[MAIL_METHODS.sendSubscribeStatus]({
    sendId: SendId.make("unknown"),
  }).pipe(Stream.runDrain, Effect.flip);
  check("send.subscribeStatus reports an unknown send", unknownSend._tag === "SendNotFoundError");

  yield* Effect.sleep("2500 millis");
  yield* Fiber.interrupt(changeFiber);
  const changed = changes.filter((change) => change._tag === "changed");
  check("changes.subscribe starts with synced", changes[0]?._tag === "synced");
  check(
    "changes.subscribe reports the action on the probed message",
    changed.some((change) => change.messageKeys.includes(ref.key)),
    `${changed.length} change events`,
  );
  check(
    "changes.subscribe reports a new arrival",
    changed.some(
      (change) =>
        change.messageIds.length > 0 &&
        change.removedMessageIds.length === 0 &&
        !change.messageKeys.includes(ref.key),
    ),
  );
  const sequences = changes.map((change) => change.sequence);
  check(
    "changes.subscribe sequence grows by one",
    sequences.slice(1).every((sequence, index) => sequence === (sequences[index] as number) + 1),
  );
});

/** Every unsubscribe path the fake mailbox can play without a network: email, page and memory. */
const exerciseFakeUnsubscribe = Effect.fn("probe.exerciseFakeUnsubscribe")(function* (
  client: MailClient,
) {
  const newsletterRef = Effect.fn("probe.newsletterRef")(function* (sender: string) {
    const page = yield* client[MAIL_METHODS.messagesSearch]({ query: sender, fields: ["sender"] });
    const message = page.messages.find((candidate) => candidate.from.address === sender);
    if (message === undefined) return yield* Effect.die(`No fake newsletter from ${sender}.`);
    return { id: message.id, key: message.key, mailboxId: message.mailboxId };
  });
  const describe = (outcome: UnsubscribeOutcome) =>
    outcome._tag === "failed" || outcome._tag === "needsYou"
      ? `${outcome._tag} ${outcome.reason}`
      : outcome._tag;

  const emailRef = yield* newsletterRef("orders@juniper.example");
  const byEmail = yield* timed(
    client[MAIL_METHODS.unsubscribeRun]({ message: emailRef, canRunPage: false }),
  );
  check(
    "unsubscribe.run sends the list's email and is done",
    byEmail.value._tag === "done" && byEmail.value.method === "email" && !byEmail.value.alreadyDone,
    `${describe(byEmail.value)}, ${byEmail.ms.toFixed(0)} ms`,
  );
  const again = yield* client[MAIL_METHODS.unsubscribeRun]({
    message: emailRef,
    canRunPage: false,
  });
  check(
    "unsubscribe.run does not repeat a list already left",
    again._tag === "done" && again.alreadyDone,
    describe(again),
  );
  const emailDetail = yield* client[MAIL_METHODS.messagesDetail]({ message: emailRef });
  check(
    "messages.detail says when the list was left",
    emailDetail.unsubscribe?.unsubscribedAt !== null &&
      emailDetail.unsubscribe?.unsubscribedAt !== undefined,
  );

  const pageRef = yield* newsletterRef("noreply@utilities.example");
  const fromBrowser = yield* client[MAIL_METHODS.unsubscribeRun]({
    message: pageRef,
    canRunPage: false,
  });
  check(
    "unsubscribe.run tells a browser client to open the page",
    fromBrowser._tag === "needsYou" &&
      fromBrowser.reason === "openPage" &&
      fromBrowser.url !== null,
    describe(fromBrowser),
  );
  const fromDesktop = yield* client[MAIL_METHODS.unsubscribeRun]({
    message: pageRef,
    canRunPage: true,
  });
  check(
    "unsubscribe.run hands the page to a desktop client with the address to use",
    fromDesktop._tag === "runPage" && fromDesktop.address.includes("@"),
    describe(fromDesktop),
  );
  if (fromDesktop._tag === "runPage") {
    const pageFailed = yield* client[MAIL_METHODS.unsubscribeReportPage]({
      attemptId: fromDesktop.attemptId,
      result: { _tag: "failed", reason: "pageFailed" },
    });
    check(
      "unsubscribe.reportPage fails when the page failed and nothing is left to try",
      pageFailed._tag === "failed" && pageFailed.reason === "pageFailed",
      describe(pageFailed),
    );
    const reused = yield* client[MAIL_METHODS.unsubscribeReportPage]({
      attemptId: fromDesktop.attemptId,
      result: { _tag: "done" },
    });
    check(
      "unsubscribe.reportPage refuses an attempt already reported",
      reused._tag === "failed" && reused.reason === "expired",
      describe(reused),
    );
  }
  const retry = yield* client[MAIL_METHODS.unsubscribeRun]({ message: pageRef, canRunPage: true });
  if (retry._tag === "runPage") {
    const needsYou = yield* client[MAIL_METHODS.unsubscribeReportPage]({
      attemptId: retry.attemptId,
      result: { _tag: "needsYou", reason: "loginRequired", pageId: "probe-page" },
    });
    check(
      "unsubscribe.reportPage passes a login wall on as needs you",
      needsYou._tag === "needsYou" && needsYou.reason === "loginRequired",
      describe(needsYou),
    );
  }
  const finalRun = yield* client[MAIL_METHODS.unsubscribeRun]({
    message: pageRef,
    canRunPage: true,
  });
  const pageDone =
    finalRun._tag === "runPage"
      ? yield* client[MAIL_METHODS.unsubscribeReportPage]({
          attemptId: finalRun.attemptId,
          result: { _tag: "done" },
        })
      : finalRun;
  check(
    "unsubscribe.reportPage records a finished page",
    pageDone._tag === "done" && pageDone.method === "page",
    describe(pageDone),
  );
});

/** Sweeping a sender: every inbox conversation of theirs, and in the fake, one batch archive. */
const exerciseSenderSweep = Effect.fn("probe.exerciseSenderSweep")(function* (
  client: MailClient,
  mode: ProbeMode,
) {
  const unified = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "unifiedInbox" },
    limit: 50,
  });
  const timings: Array<number> = [];
  let containsOwn = true;
  let refsResolve = true;
  let biggest: { readonly messages: ReadonlyArray<MessageRef> } = { messages: [] };
  let conversations = 0;
  for (const message of unified.messages) {
    const ref = { id: message.id, key: message.key, mailboxId: message.mailboxId };
    const swept = yield* timed(client[MAIL_METHODS.sweepFindSender]({ message: ref }));
    timings.push(swept.ms);
    conversations += swept.value.conversations;
    containsOwn &&= swept.value.messages.some((found) => found.key === message.key);
    for (const found of swept.value.messages.slice(0, 2)) {
      const detail = yield* client[MAIL_METHODS.messagesDetail]({ message: found }).pipe(
        Effect.option,
      );
      refsResolve &&= detail._tag === "Some";
    }
    if (swept.value.messages.length > biggest.messages.length) biggest = swept.value;
  }
  timings.sort((left, right) => left - right);
  check(
    "sweep.findSender finds the sender's inbox conversations, including this one",
    containsOwn && refsResolve,
    `${unified.messages.length} senders, ${conversations} conversations, largest ${biggest.messages.length} messages, p50 ${percentile(timings, 0.5).toFixed(1)} ms, p95 ${percentile(timings, 0.95).toFixed(1)} ms`,
  );
  if (mode !== "fake" || biggest.messages.length === 0) return;
  const batch = biggest.messages.slice(0, MAX_ACTION_MESSAGES);
  const archived = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "archive" },
    messages: batch,
  });
  check(
    "messages.act archives a whole sweep in one call",
    archived.outcomes.length === batch.length &&
      archived.outcomes.every((outcome) => outcome._tag === "applied"),
    `${batch.length} messages`,
  );
});

const SNOOZED_SCOPE = { _tag: "snoozed" } as const;
const UNIFIED_INBOX = { _tag: "unifiedInbox" } as const;

function snoozeTarget(row: ConversationSummary) {
  return { conversationId: row.conversationId, keys: row.members.map((member) => member.key) };
}

function isoIn(millis: number): string {
  return new Date(Date.now() + millis).toISOString();
}

const readInbox = (client: MailClient) =>
  client[MAIL_METHODS.conversationsList]({ scope: UNIFIED_INBOX, limit: 200 }).pipe(
    Effect.map((page) => page.conversations),
  );

const readSnoozed = (client: MailClient) =>
  client[MAIL_METHODS.conversationsList]({ scope: SNOOZED_SCOPE }).pipe(
    Effect.map((page) => page.conversations),
  );

/** Snoozing, waking, Back to inbox, Undo and dismissing, on the made-up inbox. */
const exerciseSnoozes = Effect.fn("probe.exerciseSnoozes")(function* (client: MailClient) {
  const before = yield* readInbox(client);
  const countsBefore = yield* client[MAIL_METHODS.messagesCounts]({});
  const badgeBefore = yield* client[MAIL_METHODS.messagesInboxUnread]({});
  const ordinary = before.filter((row) => !row.isFlagged && row.snooze === undefined);
  const [soon, later, undone, unreadOne] = [
    ordinary[3],
    ordinary[4],
    ordinary[5],
    ordinary.find((row) => row.unreadCount > 0),
  ];
  if (soon === undefined || later === undefined || undone === undefined) {
    check("snooze: the inbox has rows to snooze", false);
    return;
  }
  const snoozeSoon = yield* timed(
    client[MAIL_METHODS.snoozeApply]({
      command: { _tag: "snooze", wakeAt: isoIn(3_000), reason: { _tag: "time" } },
      targets: [snoozeTarget(soon)],
    }),
  );
  yield* client[MAIL_METHODS.snoozeApply]({
    command: {
      _tag: "snooze",
      wakeAt: isoIn(3_600_000),
      reason: { _tag: "beforeDue", dueOn: "2030-01-02" },
    },
    targets: [snoozeTarget(later)],
  });
  const inboxNow = yield* timed(readInbox(client));
  const snoozedNow = yield* timed(readSnoozed(client));
  const countsNow = yield* client[MAIL_METHODS.messagesCounts]({});
  const inboxIds = new Set(inboxNow.value.map((row) => row.conversationId));
  check(
    "snooze hides conversations from the inbox",
    !inboxIds.has(soon.conversationId) && !inboxIds.has(later.conversationId),
    `snooze ${snoozeSoon.ms.toFixed(1)} ms, inbox read ${inboxNow.ms.toFixed(1)} ms`,
  );
  check(
    "Snoozed lists them soonest first with their wake time",
    snoozedNow.value[0]?.conversationId === soon.conversationId &&
      snoozedNow.value[1]?.conversationId === later.conversationId &&
      snoozedNow.value.every((row) => row.snooze?._tag === "snoozed"),
    `${snoozedNow.value.length} rows, ${snoozedNow.ms.toFixed(1)} ms`,
  );
  check(
    "counts: snoozed conversations leave the inbox count and join the Snoozed count",
    countsNow.snoozed === countsBefore.snoozed + 2 && countsNow.nextWakeAt !== null,
    `inbox ${countsBefore.inbox} → ${countsNow.inbox}, snoozed ${countsBefore.snoozed} → ${countsNow.snoozed}, next ${countsNow.nextWakeAt}`,
  );
  if (unreadOne !== undefined) {
    yield* client[MAIL_METHODS.snoozeApply]({
      command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
      targets: [snoozeTarget(unreadOne)],
    });
    const badge = yield* client[MAIL_METHODS.messagesInboxUnread]({});
    check(
      "the Dock badge leaves out a snoozed unread conversation",
      badge.conversations <= badgeBefore.conversations - 1,
      `${badgeBefore.conversations} → ${badge.conversations}`,
    );
    yield* client[MAIL_METHODS.snoozeApply]({
      command: { _tag: "cancel" },
      targets: [snoozeTarget(unreadOne)],
    });
  }

  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
    targets: [snoozeTarget(undone)],
  });
  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "cancel" },
    targets: [snoozeTarget(undone)],
  });
  const afterUndo = (yield* readInbox(client)).find(
    (row) => row.conversationId === undone.conversationId,
  );
  check(
    "Undo puts a snoozed conversation back as it was, unmarked",
    afterUndo !== undefined && afterUndo.snooze === undefined,
  );

  yield* Effect.sleep("4500 millis");
  const woken = (yield* readInbox(client)).find(
    (row) => row.conversationId === soon.conversationId,
  );
  const stillSnoozed = yield* readSnoozed(client);
  check(
    "a snooze running out brings the conversation back, marked",
    woken?.snooze?._tag === "returned" &&
      !stillSnoozed.some((row) => row.conversationId === soon.conversationId),
    woken?.snooze?.wakeAt ?? "not back",
  );

  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "wake" },
    targets: [snoozeTarget(later)],
  });
  const backNow = (yield* readInbox(client)).find(
    (row) => row.conversationId === later.conversationId,
  );
  check(
    "Back to inbox returns a snoozed conversation now, keeping why it was snoozed",
    backNow?.snooze?._tag === "returned" && backNow.snooze.reason._tag === "beforeDue",
  );
  check("returned conversations keep the inbox order", inboxOrdered(yield* readInbox(client)));

  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "dismiss" },
    targets: [snoozeTarget(soon), snoozeTarget(later)],
  });
  const dismissed = (yield* readInbox(client)).filter(
    (row) =>
      row.conversationId === soon.conversationId || row.conversationId === later.conversationId,
  );
  check(
    "opening or acting on a returned conversation takes its mark off and keeps it in place",
    dismissed.length === 2 && dismissed.every((row) => row.snooze?._tag === "seen"),
  );

  const renewals = yield* client[MAIL_METHODS.conversationsSearch]({
    query: "Renew by",
    fields: ["subject"],
  });
  const renewal = renewals.conversations[0]?.latest;
  const team = (yield* client[MAIL_METHODS.conversationsSearch]({
    query: "Team dinner",
    fields: ["subject"],
  })).conversations[0]?.latest;
  if (renewal === undefined || team === undefined) {
    check("deadline: the made-up mailbox has its deadline mail", false);
    return;
  }
  const refOf = (message: MessageSummary) => ({
    id: message.id,
    key: message.key,
    mailboxId: message.mailboxId,
  });
  const renewalDetail = yield* timed(
    client[MAIL_METHODS.messagesDetail]({ message: refOf(renewal) }),
  );
  const teamDetail = yield* client[MAIL_METHODS.messagesDetail]({ message: refOf(team) });
  check(
    "message detail carries the deadline the email states",
    renewalDetail.value.deadline !== undefined && teamDetail.deadline !== undefined,
    `renewal due ${renewalDetail.value.deadline?.dueOn ?? "none"}, RSVP due ${teamDetail.deadline?.dueOn ?? "none"}, ${renewalDetail.ms.toFixed(1)} ms`,
  );
});

function snoozeBookDirectory(home: string): string {
  return NodePath.join(home, "Library", "Application Support", "Maildust");
}

function refusalOf(result: { readonly _tag: string; readonly failure?: unknown }): string | null {
  if (result._tag !== "Failure") return null;
  const failure = result.failure as { readonly _tag?: string; readonly reason?: string };
  return failure._tag === "SnoozeRefusedError" ? (failure.reason ?? "") : (failure._tag ?? "other");
}

const DAY_MILLIS = 86_400_000;

/** Every row of a list, page by page, up to a bound. */
const readAll = Effect.fn("probe.readAll")(function* (
  client: MailClient,
  scope: ListScope,
  maxPages = 30,
) {
  const rows: Array<ConversationSummary> = [];
  let cursor: MessageCursor | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result: ConversationPage = yield* client[MAIL_METHODS.conversationsList]({
      scope,
      limit: 200,
      ...(cursor === null ? {} : { cursor }),
    });
    rows.push(...result.conversations);
    cursor = result.nextCursor;
    if (cursor === null) break;
  }
  return rows;
});

const isOlderThan = (row: ConversationSummary, since: string) =>
  Date.parse(row.latest.receivedAt) < Date.parse(since);

/** Starting the inbox at a time: what shows, what stays reachable, counts, and a failed save. */
const exerciseInboxStart = Effect.fn("probe.exerciseInboxStart")(function* (
  client: MailClient,
  home: string,
) {
  const initial = yield* client[MAIL_METHODS.inboxStartGet]({});
  check(
    "inbox start is unset and the day-one question unanswered at first",
    initial.startsAt === null && !initial.decided,
    `${initial.conversations} conversations in the server's inboxes`,
  );
  const since = isoIn(-7 * DAY_MILLIS);
  const everything = yield* readAll(client, UNIFIED_INBOX);
  const old = everything.filter(
    (row) => !row.isFlagged && row.snooze === undefined && isOlderThan(row, since),
  );
  const [oldFlagged, oldSnoozed] = [old[0], old[1]];
  const oldOutsideGmail = old
    .slice(2)
    .find((row) => row.members.every((member) => !member.mailboxId.includes("All%20Mail")));
  if (oldFlagged === undefined || oldSnoozed === undefined || oldOutsideGmail === undefined) {
    check("inbox start: the made-up inbox has old mail", false);
    return;
  }
  const latestRef = (row: ConversationSummary) => ({
    id: row.latest.id,
    key: row.latest.key,
    mailboxId: row.latest.mailboxId,
  });
  yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "flag" },
    messages: [latestRef(oldFlagged)],
  });
  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(2_500), reason: { _tag: "time" } },
    targets: [snoozeTarget(oldSnoozed)],
  });
  const countsBefore = yield* timed(client[MAIL_METHODS.messagesCounts]({}));
  const badgeBefore = yield* timed(client[MAIL_METHODS.messagesInboxUnread]({}));
  const pageBefore = yield* timed(readInbox(client));
  const set = yield* timed(client[MAIL_METHODS.inboxStartSet]({ startsAt: since }));
  const countsAfter = yield* timed(client[MAIL_METHODS.messagesCounts]({}));
  const badgeAfter = yield* timed(client[MAIL_METHODS.messagesInboxUnread]({}));
  const pageAfter = yield* timed(readInbox(client));
  check(
    "starting from zero is saved and answers the day-one question",
    set.value.startsAt === since && set.value.decided,
    `${set.ms.toFixed(1)} ms`,
  );
  const visible = yield* readAll(client, UNIFIED_INBOX);
  check(
    "the inbox then shows only recent, flagged or returned conversations",
    visible.every((row) => !isOlderThan(row, since) || row.isFlagged || row.snooze !== undefined) &&
      visible.length < everything.length,
    `${everything.length} → ${visible.length} rows`,
  );
  check(
    "the inbox count follows, and so does the Dock badge",
    countsAfter.value.inbox === visible.length &&
      countsAfter.value.inbox < countsBefore.value.inbox &&
      badgeAfter.value.conversations <= badgeBefore.value.conversations,
    `inbox ${countsBefore.value.inbox} → ${countsAfter.value.inbox} (${countsBefore.ms.toFixed(1)} → ${countsAfter.ms.toFixed(1)} ms); badge ${badgeBefore.value.conversations} → ${badgeAfter.value.conversations} (${badgeBefore.ms.toFixed(1)} → ${badgeAfter.ms.toFixed(1)} ms); first page ${pageBefore.ms.toFixed(1)} → ${pageAfter.ms.toFixed(1)} ms`,
  );
  check(
    "an old flagged conversation still leads the inbox",
    pageAfter.value.some(
      (row) => row.conversationId === oldFlagged.conversationId && row.isFlagged,
    ),
  );
  yield* Effect.sleep("3500 millis");
  const backNow = (yield* readInbox(client)).find(
    (row) => row.conversationId === oldSnoozed.conversationId,
  );
  check(
    "an old conversation back from a snooze shows, marked",
    backNow?.snooze?._tag === "returned",
  );
  const settled = yield* readAll(client, { _tag: "place", role: "archive" }, 40);
  check(
    "old inbox mail is listed under Settled",
    settled.some((row) => row.conversationId === oldOutsideGmail.conversationId) &&
      !visible.some((row) => row.conversationId === oldOutsideGmail.conversationId),
    `${settled.length} Settled rows`,
  );
  const found = yield* client[MAIL_METHODS.conversationsSearch]({
    query: oldOutsideGmail.latest.subject,
    fields: ["subject"],
    filters: { accountId: oldOutsideGmail.latest.accountId },
    limit: 200,
  });
  check(
    "old inbox mail is found by search",
    found.conversations.some((row) => row.conversationId === oldOutsideGmail.conversationId),
  );
  const directory = snoozeBookDirectory(home);
  NodeFs.chmodSync(directory, 0o555);
  const unsaved = yield* client[MAIL_METHODS.inboxStartSet]({ startsAt: null }).pipe(Effect.result);
  NodeFs.chmodSync(directory, 0o755);
  const kept = yield* client[MAIL_METHODS.inboxStartGet]({});
  check(
    "a start that cannot be saved is refused and changes nothing",
    unsaved._tag === "Failure" &&
      (unsaved.failure as { readonly _tag?: string })._tag === "InboxStartNotSavedError" &&
      kept.startsAt === since,
  );
  yield* client[MAIL_METHODS.inboxStartSet]({ startsAt: null });
  const countsEverything = yield* client[MAIL_METHODS.messagesCounts]({});
  check(
    "showing everything brings the old mail back",
    countsEverything.inbox > countsAfter.value.inbox,
    `inbox ${countsAfter.value.inbox} → ${countsEverything.inbox}`,
  );
});

/** Snoozes that must be refused: mail in no inbox, and a book that cannot be saved. */
const exerciseSnoozeRefusals = Effect.fn("probe.exerciseSnoozeRefusals")(function* (
  client: MailClient,
  home: string,
) {
  const sent = yield* client[MAIL_METHODS.conversationsList]({
    scope: { _tag: "place", role: "sent" },
    limit: 50,
  });
  const inboxIds = new Set(
    (yield* client[MAIL_METHODS.conversationsSearch]({
      query: "e",
      fields: ["subject"],
      scope: UNIFIED_INBOX,
      limit: 200,
    })).conversations.map((row) => row.conversationId),
  );
  const sentRow = sent.conversations.find(
    (row) => !inboxIds.has(row.conversationId) && !row.conversationId.startsWith("conv-featured"),
  );
  if (sentRow !== undefined) {
    const refused = yield* client[MAIL_METHODS.snoozeApply]({
      command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
      targets: [snoozeTarget(sentRow)],
    }).pipe(Effect.result);
    const snoozed = yield* readSnoozed(client);
    check(
      "snoozing mail in no inbox is refused and saves nothing",
      refusalOf(refused) === "notInInbox" &&
        !snoozed.some((row) => row.conversationId === sentRow.conversationId),
      refusalOf(refused) ?? "accepted",
    );
  }
  const row = (yield* readInbox(client)).find(
    (candidate) => !candidate.isFlagged && candidate.snooze === undefined,
  );
  if (row === undefined) return;
  const directory = snoozeBookDirectory(home);
  const bookBefore = NodeFs.readFileSync(NodePath.join(directory, "snoozed-sample.json"), "utf8");
  NodeFs.chmodSync(directory, 0o555);
  const unsaved = yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
    targets: [snoozeTarget(row)],
  }).pipe(Effect.result);
  NodeFs.chmodSync(directory, 0o755);
  const stillInInbox = (yield* readInbox(client)).some(
    (candidate) => candidate.conversationId === row.conversationId,
  );
  const bookAfter = NodeFs.readFileSync(NodePath.join(directory, "snoozed-sample.json"), "utf8");
  check(
    "a snooze that cannot be saved is refused, and the conversation stays in the inbox",
    refusalOf(unsaved) === "notSaved" && stillInInbox && bookAfter === bookBefore,
    refusalOf(unsaved) ?? "accepted",
  );
});

/**
 * Mailbox roles come from the names the app always knew, then fill gaps from Mail's Mailbox
 * Behaviours and names in other languages; an IMAP account with no archive gets one made the
 * first time it settles, once; On My Mac never does.
 */
const exerciseMailboxRoles = Effect.fn("probe.exerciseMailboxRoles")(function* (
  client: MailClient,
) {
  const refOf = (message: MessageSummary): MessageRef => ({
    id: message.id,
    key: message.key,
    mailboxId: message.mailboxId,
  });
  const roleOf = (mailboxes: ReadonlyArray<Mailbox>, accountId: string, name: string) =>
    mailboxes.find((mailbox) => mailbox.accountId === accountId && mailbox.displayName === name)
      ?.role;
  const before = yield* client[MAIL_METHODS.mailboxesList]({});
  check(
    "German mailbox names get their roles",
    roleOf(before, "acct-family", "Archiv") === "archive" &&
      roleOf(before, "acct-family", "Papierkorb") === "trash" &&
      roleOf(before, "acct-family", "Gesendet") === "sent" &&
      roleOf(before, "acct-family", "Entwürfe") === "drafts" &&
      roleOf(before, "acct-family", "Spam") === "junk",
  );
  check(
    "Mail's Mailbox Behaviours name the archive no name gave, by its exact path",
    roleOf(before, "acct-side", "Kept") === "archive" &&
      roleOf(before, "acct-side", "kept") === "other",
  );
  const archivesOf = (mailboxes: ReadonlyArray<Mailbox>, accountId: string) =>
    mailboxes.filter((mailbox) => mailbox.accountId === accountId && mailbox.role === "archive");
  check("an IMAP account can start with no archive", archivesOf(before, "acct-club").length === 0);
  const clubInbox = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "place", role: "inbox", accountId: AccountId.make("acct-club") },
    limit: 2,
  });
  const [first, second] = clubInbox.messages;
  if (first === undefined || second === undefined) {
    check("settling makes the missing archive", false, "the club inbox has fewer than two");
    return;
  }
  const settleFirst = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "archive" },
    messages: [refOf(first)],
  });
  const afterFirst = yield* client[MAIL_METHODS.mailboxesList]({});
  const made = archivesOf(afterFirst, "acct-club");
  const movedFirst = settleFirst.outcomes[0];
  check(
    "settling makes the missing archive and moves the mail into it",
    made.length === 1 &&
      made[0]?.displayName === "Archive" &&
      movedFirst?._tag === "applied" &&
      movedFirst.message?.mailboxId === made[0]?.id,
  );
  yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "archive" },
    messages: [refOf(second)],
  });
  const afterSecond = yield* client[MAIL_METHODS.mailboxesList]({});
  check(
    "a second settle makes no second archive",
    archivesOf(afterSecond, "acct-club").length === 1,
  );
  const localMail = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "place", role: "trash", accountId: AccountId.make("on-my-mac") },
    limit: 1,
  });
  const local = localMail.messages[0];
  if (local === undefined) {
    skip("On My Mac is never given an archive", "no On My Mac mail in the fake store");
    return;
  }
  const settleLocal = yield* client[MAIL_METHODS.messagesAct]({
    action: { _tag: "archive" },
    messages: [refOf(local)],
  });
  const localOutcome = settleLocal.outcomes[0];
  const afterLocal = yield* client[MAIL_METHODS.mailboxesList]({});
  check(
    "On My Mac is never given an archive and says so",
    localOutcome?._tag === "failed" &&
      localOutcome.reason === "noMailbox" &&
      archivesOf(afterLocal, "on-my-mac").length === 0,
  );
});

const exercise = Effect.fn("probe.exercise")(function* (mode: ProbeMode, home: string | null) {
  const client = yield* RpcClient.make(MailRpcGroup);
  const reads = yield* exerciseReads(client, mode);
  if (mode === "fake") yield* exerciseMailboxRoles(client);
  if (mode === "readonly") yield* exerciseReadOnlyWrites(client, reads);
  else yield* exerciseFakeWrites(client, reads);
  yield* exerciseSenderSweep(client, mode);
  if (mode === "fake") yield* exerciseSnoozes(client);
  if (mode === "fake" && home !== null) yield* exerciseSnoozeRefusals(client, home);
  if (mode === "fake" && home !== null) yield* exerciseInboxStart(client, home);
});

/** After the book was damaged: it is set aside, the server starts empty, and snoozes save again. */
const checkDamagedBook = Effect.fn("probe.checkDamagedBook")(function* (
  home: string,
  before: NonNullable<Effect.Success<ReturnType<typeof snoozeBeforeRestart>>>,
) {
  const client = yield* RpcClient.make(MailRpcGroup);
  const files = NodeFs.readdirSync(snoozeBookDirectory(home));
  const setAside = files.filter((name) => name.startsWith("snoozed-sample.json.unreadable-"));
  const snoozed = yield* readSnoozed(client);
  const row = (yield* readInbox(client)).find(
    (candidate) => !candidate.isFlagged && candidate.snooze === undefined,
  );
  const saved =
    row === undefined
      ? null
      : yield* client[MAIL_METHODS.snoozeApply]({
          command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
          targets: [snoozeTarget(row)],
        }).pipe(Effect.result);
  const keptDamage =
    setAside.length === 1 &&
    NodeFs.readFileSync(NodePath.join(snoozeBookDirectory(home), setAside[0] ?? ""), "utf8") ===
      DAMAGED_BOOK;
  const start = yield* client[MAIL_METHODS.inboxStartGet]({});
  const startSetAside = files.filter((name) =>
    name.startsWith("inbox-start-sample.json.unreadable-"),
  );
  check(
    "an unreadable inbox start is set aside, and the day-one question comes back",
    startSetAside.length === 1 && start.startsAt === null && !start.decided,
    startSetAside.join(", "),
  );
  check(
    "an unreadable snooze book is set aside, not overwritten, and the server starts empty",
    keptDamage && snoozed.length === 0 && saved?._tag === "Success",
    `${setAside.join(", ")}; ${snoozed.length} snoozed at start`,
  );
  const startsAt = isoIn(-7 * DAY_MILLIS);
  yield* client[MAIL_METHODS.inboxStartSet]({ startsAt });
  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
    targets: [snoozeTarget(before.oldOne)],
  });
  const ahead = yield* client[MAIL_METHODS.inboxStartSet]({ startsAt: isoIn(2 * DAY_MILLIS) }).pipe(
    Effect.result,
  );
  const nonsense = yield* client[MAIL_METHODS.inboxStartSet]({ startsAt: "bad" }).pipe(Effect.exit);
  const unchanged = yield* client[MAIL_METHODS.inboxStartGet]({});
  check(
    "a start that is not a real time, or is days ahead, is refused and changes nothing",
    ahead._tag === "Failure" &&
      (ahead.failure as { readonly reason?: string }).reason === "invalid" &&
      nonsense._tag === "Failure" &&
      unchanged.startsAt === startsAt,
  );
  yield* Effect.sleep("8 seconds");
  const inbox = yield* readAll(client, UNIFIED_INBOX);
  const woken = inbox.find((row) => row.conversationId === before.oldOne.conversationId);
  const stillSnoozed = yield* readSnoozed(client);
  check(
    "a reply synced late and dated before the start wakes an old snoozed thread into the inbox, marked",
    woken?.snooze?._tag === "returned" &&
      woken.messageCount > before.oldOne.messageCount &&
      isOlderThan(woken, startsAt) &&
      !stillSnoozed.some((row) => row.conversationId === before.oldOne.conversationId),
    woken === undefined
      ? "not in the inbox"
      : `${woken.snooze?._tag ?? "unmarked"}, ${woken.messageCount} messages, latest ${woken.latest.receivedAt}`,
  );
});

const DAMAGED_BOOK = '{"entries":[{"keys":["<fake-1@mailb';

/** Before a restart: one snooze far off, one about to run out, and one a reply will wake. */
const snoozeBeforeRestart = Effect.fn("probe.snoozeBeforeRestart")(function* () {
  const client = yield* RpcClient.make(MailRpcGroup);
  const ordinary = (yield* readInbox(client)).filter(
    (row) => !row.isFlagged && row.snooze === undefined,
  );
  const [farOff, overdue, replied] = [ordinary[6], ordinary[7], ordinary[8]];
  if (farOff === undefined || overdue === undefined || replied === undefined) return null;
  const startsAt = isoIn(-7 * DAY_MILLIS);
  const oldOne = (yield* readAll(client, UNIFIED_INBOX)).find(
    (row) => !row.isFlagged && row.snooze === undefined && isOlderThan(row, startsAt),
  );
  if (oldOne === undefined) return null;
  yield* client[MAIL_METHODS.inboxStartSet]({ startsAt });
  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(3_600_000), reason: { _tag: "time" } },
    targets: [snoozeTarget(farOff), snoozeTarget(replied)],
  });
  yield* client[MAIL_METHODS.snoozeApply]({
    command: { _tag: "snooze", wakeAt: isoIn(1_500), reason: { _tag: "time" } },
    targets: [snoozeTarget(overdue)],
  });
  return { farOff, overdue, replied, oldOne, startsAt };
});

const checkAfterRestart = Effect.fn("probe.checkAfterRestart")(function* (
  before: NonNullable<Effect.Success<ReturnType<typeof snoozeBeforeRestart>>>,
) {
  const client = yield* RpcClient.make(MailRpcGroup);
  const start = yield* client[MAIL_METHODS.inboxStartGet]({});
  check(
    "where the inbox starts survives a server restart",
    start.startsAt === before.startsAt && start.decided,
    start.startsAt ?? "unset",
  );
  const snoozed = yield* readSnoozed(client);
  const inbox = yield* readInbox(client);
  const oldShownAtStart = (yield* readAll(client, UNIFIED_INBOX)).some(
    (row) => row.conversationId === before.oldOne.conversationId,
  );
  check(
    "a snooze survives a server restart",
    snoozed.some((row) => row.conversationId === before.farOff.conversationId) &&
      !inbox.some((row) => row.conversationId === before.farOff.conversationId),
  );
  check(
    "a snooze that ran out while the server was down wakes at start, marked",
    inbox.find((row) => row.conversationId === before.overdue.conversationId)?.snooze?._tag ===
      "returned",
  );
  yield* Effect.sleep("9 seconds");
  const afterReply = yield* readInbox(client);
  const oldNow = afterReply.find((row) => row.conversationId === before.oldOne.conversationId);
  const settledNow = yield* readAll(client, { _tag: "place", role: "archive" }, 40);
  const shownNow = new Set([
    ...(yield* readAll(client, UNIFIED_INBOX)).map((row) => row.conversationId),
    ...(yield* readSnoozed(client)).map((row) => row.conversationId),
  ]);
  check(
    "Settled lists nothing the inbox or Snoozed shows, a thread with a recent reply included",
    settledNow.length > 0 &&
      settledNow.every((row) => !shownNow.has(row.conversationId)) &&
      !settledNow.some((row) => row.conversationId === before.oldOne.conversationId),
    `${settledNow.length} Settled rows, ${shownNow.size} shown in Inbox or Snoozed`,
  );
  check(
    "a new message in an old conversation brings it into the inbox",
    !oldShownAtStart && oldNow !== undefined && oldNow.latest.key !== before.oldOne.latest.key,
    oldNow === undefined ? "not in the inbox" : `${oldNow.messageCount} messages`,
  );
  const replied = afterReply.find((row) => row.conversationId === before.replied.conversationId);
  const stillSnoozed = yield* readSnoozed(client);
  check(
    "a new message in a snoozed conversation wakes it at once, as ordinary new mail",
    replied !== undefined &&
      replied.snooze === undefined &&
      replied.latest.key !== before.replied.latest.key &&
      !stillSnoozed.some((row) => row.conversationId === before.replied.conversationId),
    replied === undefined ? "not back" : `${replied.messageCount} messages`,
  );
});

type ProbeMode = "fake" | "readonly";

interface ProbeOptions {
  readonly serverEntry: string;
  readonly desktopBootstrap: boolean;
  readonly mode: ProbeMode;
}

/**
 * `probe.ts [server entry] [--desktop-bootstrap] [--readonly]`: the entry defaults to the source;
 * `--desktop-bootstrap` hands port and token over on fd 3 as the desktop does; `--readonly` reads
 * the real store with every action and send refused, and checks only what can be checked that way.
 */
function readOptions(argv: ReadonlyArray<string>): ProbeOptions {
  const desktopBootstrap = argv.includes("--desktop-bootstrap");
  const entryArgument = argv.find((argument) => !argument.startsWith("--"));
  return {
    serverEntry:
      entryArgument === undefined
        ? NodePath.join(import.meta.dirname, "../src/bin.ts")
        : NodePath.resolve(entryArgument),
    desktopBootstrap,
    mode: argv.includes("--readonly") ? "readonly" : "fake",
  };
}

function startServer(
  options: ProbeOptions,
  port: number,
  token: string,
  extraEnv: Record<string, string> = {},
) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("MAILDUST_")),
  );
  const modeEnv =
    options.mode === "readonly"
      ? { MAILDUST_MODE: "readonly" }
      : {
          MAILDUST_MODE: "fake",
          MAILDUST_ADAPTER: "fake",
          MAILDUST_SCRIPTING: "recording",
          MAILDUST_FAKE_ARRIVAL_SECONDS: "1",
        };
  const env = { ...inherited, ...modeEnv, ...extraEnv };
  if (!options.desktopBootstrap) {
    return NodeChildProcess.spawn(process.execPath, [options.serverEntry], {
      env: { ...env, MAILDUST_PORT: String(port), MAILDUST_TOKEN: token },
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  const child = NodeChildProcess.spawn(
    process.execPath,
    [options.serverEntry, "--bootstrap-fd", "3"],
    { env, stdio: ["ignore", "ignore", "inherit", "pipe"] },
  );
  const bootstrapPipe = child.stdio[3];
  if (bootstrapPipe !== null && bootstrapPipe !== undefined && "end" in bootstrapPipe) {
    bootstrapPipe.end(`${JSON.stringify({ port, token })}\n`);
  }
  return child;
}

/** The sender icon route: refused without the token, an image or 204 with it. */
async function checkSenderIcons(origin: string, token: string, mode: ProbeMode): Promise<void> {
  const iconUrl = (address: string, withToken: boolean, size = 56) =>
    `${origin}${SENDER_ICON_PATH}?address=${encodeURIComponent(address)}&size=${size}${withToken ? `&token=${token}` : ""}`;
  const refused = await fetch(iconUrl("orders@juniper.example", false));
  check("sender-icon without the token is refused", refused.status === 401);
  const badSize = await fetch(iconUrl("orders@juniper.example", true, 4000));
  check("sender-icon refuses a size out of range", badSize.status === 400);
  if (mode === "fake") {
    const started = performance.now();
    const found = await fetch(iconUrl("orders@juniper.example", true));
    const body = new Uint8Array(await found.arrayBuffer());
    check(
      "sender-icon answers with an image script cannot run in",
      found.status === 200 &&
        found.headers.get("content-type") === "image/svg+xml" &&
        (found.headers.get("content-security-policy") ?? "").includes("default-src 'none'") &&
        body.byteLength > 0,
      `${(performance.now() - started).toFixed(0)} ms`,
    );
    const missing = await fetch(iconUrl("someone@nowhere.example", true));
    check(
      "sender-icon answers 204 with no body when there is no icon",
      missing.status === 204 && (await missing.arrayBuffer()).byteLength === 0,
    );
    return;
  }
  const started = performance.now();
  const answered = await fetch(iconUrl("notifications@github.com", true));
  const type = answered.headers.get("content-type") ?? "";
  check(
    "sender-icon answers with an image or 204",
    (answered.status === 200 && type.startsWith("image/")) || answered.status === 204,
    `${answered.status} ${type}, ${(performance.now() - started).toFixed(0)} ms`,
  );
}

async function stopServer(child: NodeChildProcess.ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  process.kill(child.pid, "SIGTERM");
  await exited;
}

/**
 * Snoozes, stops the server, and starts it again on the same home: the snoozes are still there,
 * one that ran out meanwhile wakes at start, and a reply arriving in a snoozed one wakes it.
 */
async function checkSnoozeRestart(options: ProbeOptions, home: string): Promise<void> {
  const token = NodeCrypto.randomBytes(24).toString("base64url");
  const firstPort = await freePort();
  const firstOrigin = `http://127.0.0.1:${firstPort}`;
  const first = startServer(options, firstPort, token, { HOME: home });
  let before: Effect.Success<ReturnType<typeof snoozeBeforeRestart>> = null;
  try {
    await waitForHealth(firstOrigin);
    before = await Effect.runPromise(
      snoozeBeforeRestart().pipe(
        Effect.scoped,
        Effect.provide(makeClientLayer(makeSocketUrl(firstOrigin, token))),
      ),
    );
  } finally {
    await stopServer(first);
  }
  if (before === null) {
    check("snooze restart: the inbox has rows to snooze", false);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const secondPort = await freePort();
  const secondOrigin = `http://127.0.0.1:${secondPort}`;
  const second = startServer(options, secondPort, token, {
    HOME: home,
    MAILDUST_FAKE_ARRIVAL_SECONDS: "4",
    MAILDUST_FAKE_ARRIVAL_CONVERSATION: `${before.replied.conversationId},${before.oldOne.conversationId}`,
  });
  try {
    await waitForHealth(secondOrigin);
    await Effect.runPromise(
      checkAfterRestart(before).pipe(
        Effect.scoped,
        Effect.provide(makeClientLayer(makeSocketUrl(secondOrigin, token))),
      ),
    );
  } finally {
    await stopServer(second);
  }
  NodeFs.writeFileSync(
    NodePath.join(snoozeBookDirectory(home), "snoozed-sample.json"),
    DAMAGED_BOOK,
  );
  NodeFs.writeFileSync(
    NodePath.join(snoozeBookDirectory(home), "inbox-start-sample.json"),
    '{"startsAt":"bad","decided":true}',
  );
  const thirdPort = await freePort();
  const thirdOrigin = `http://127.0.0.1:${thirdPort}`;
  const third = startServer(options, thirdPort, token, {
    HOME: home,
    MAILDUST_FAKE_ARRIVAL_SECONDS: "6",
    MAILDUST_FAKE_ARRIVAL_AGE_MINUTES: String(10 * 24 * 60),
    MAILDUST_FAKE_ARRIVAL_CONVERSATION: before.oldOne.conversationId,
  });
  try {
    await waitForHealth(thirdOrigin);
    await Effect.runPromise(
      checkDamagedBook(home, before).pipe(
        Effect.scoped,
        Effect.provide(makeClientLayer(makeSocketUrl(thirdOrigin, token))),
      ),
    );
  } finally {
    await stopServer(third);
  }
}

async function main(): Promise<void> {
  const options = readOptions(process.argv.slice(2));
  const port = await freePort();
  const token = NodeCrypto.randomBytes(24).toString("base64url");
  const origin = `http://127.0.0.1:${port}`;
  const home =
    options.mode === "fake"
      ? NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "maildust-probe-home-"))
      : null;
  const child = startServer(options, port, token, home === null ? {} : { HOME: home });
  console.log(
    `server ${NodePath.basename(options.serverEntry)} pid ${child.pid}, ${options.mode} mode, ${options.desktopBootstrap ? "desktop bootstrap" : "environment"} config`,
  );
  try {
    await waitForHealth(origin);
    check("upgrade without a token is refused", (await upgradeStatus(port, "/ws")) === 401);
    check(
      "upgrade with a wrong token is refused",
      (await upgradeStatus(port, "/ws?token=wrong")) === 401,
    );
    const accepted = await upgradeStatus(
      port,
      new URL(makeSocketUrl(origin, token)).pathname + new URL(makeSocketUrl(origin, token)).search,
    );
    check("upgrade with the launch token is accepted", accepted === 101);
    await checkSenderIcons(origin, token, options.mode);
    await Effect.runPromise(
      exercise(options.mode, home).pipe(
        Effect.scoped,
        Effect.provide(makeClientLayer(makeSocketUrl(origin, token))),
      ),
    );
  } finally {
    await stopServer(child);
  }
  if (home !== null) {
    await checkSnoozeRestart(options, NodeFs.mkdtempSync(NodePath.join(home, "restart-")));
  }
  const failed = results.filter((result) => !result.passed);
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
