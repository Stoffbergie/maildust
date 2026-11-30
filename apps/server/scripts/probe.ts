// @effect-diagnostics nodeBuiltinImport:off -- A standalone script that owns its child server process.
// @effect-diagnostics globalConsole:off -- The script reports to its terminal.
// @effect-diagnostics globalFetch:off globalTimers:off -- Readiness polling runs before any Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  MAIL_METHODS,
  MailboxId,
  MailRpcGroup,
  MessageCursor,
  MessageId,
  MessageKey,
  SendId,
  type MailChange,
  type MessageSummary,
  type SendStatus,
} from "@mailbridge/contracts";
import { makeSocketUrl } from "@mailbridge/shared/connectionUrl";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { RpcClient, RpcSerialization } from "effect/rpc";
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

const exercise = Effect.gen(function* () {
  const client = yield* RpcClient.make(MailRpcGroup);

  const status = yield* client[MAIL_METHODS.engineGetStatus]({});
  check("engine.getStatus", status.store._tag === "readable", `store ${status.store._tag}`);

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

  const mailboxes = yield* timed(client[MAIL_METHODS.mailboxesList]({}));
  const inboxes = mailboxes.value.filter((mailbox) => mailbox.role === "inbox");
  check(
    "mailboxes.list",
    inboxes.length > 0,
    `${mailboxes.value.length} mailboxes, ${mailboxes.ms.toFixed(1)} ms`,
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
  const sorted = unified.value.messages.every(
    (message, index, all) =>
      index === 0 || (all[index - 1] as MessageSummary).receivedAt >= message.receivedAt,
  );
  check("messages.list is newest first", sorted);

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

  const badCursor = yield* client[MAIL_METHODS.messagesList]({
    scope: { _tag: "unifiedInbox" },
    cursor: MessageCursor.make("not-a-cursor"),
  }).pipe(Effect.flip);
  check("messages.list rejects a bad cursor", badCursor._tag === "InvalidCursorError");

  const search = yield* timed(client[MAIL_METHODS.messagesSearch]({ query: "launch" }));
  check(
    "messages.search",
    search.value.messages.length > 0,
    `${search.value.messages.length} rows, ${search.ms.toFixed(1)} ms`,
  );
  const senderSearch = yield* client[MAIL_METHODS.messagesSearch]({
    query: "example.net",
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
      (detail.value.body.html !== null || detail.value.body.text !== null),
    `${detail.ms.toFixed(1)} ms, ${detail.value.attachments.length} attachments`,
  );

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
  check("messages.attachment returns the bytes", attachmentFetched);
  check("messages.attachment reports one not downloaded yet", attachmentNotDownloaded);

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

  const account = accounts.value[0];
  if (account === undefined) return yield* Effect.die("No account to send from.");
  const sendId = SendId.make(NodeCrypto.randomUUID());
  const draft = {
    accountId: account.id,
    fromAddress: account.addresses[0] ?? "",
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
    "send.subscribeStatus ends delivered",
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

interface ProbeOptions {
  readonly serverEntry: string;
  readonly desktopBootstrap: boolean;
}

/** `probe.ts [server entry] [--desktop-bootstrap]`: the entry defaults to the source; the flag hands port and token over on fd 3 as the desktop does. */
function readOptions(argv: ReadonlyArray<string>): ProbeOptions {
  const desktopBootstrap = argv.includes("--desktop-bootstrap");
  const entryArgument = argv.find((argument) => !argument.startsWith("--"));
  return {
    serverEntry:
      entryArgument === undefined
        ? NodePath.join(import.meta.dirname, "../src/bin.ts")
        : NodePath.resolve(entryArgument),
    desktopBootstrap,
  };
}

function startServer(options: ProbeOptions, port: number, token: string) {
  const env = {
    ...process.env,
    MAILBRIDGE_ADAPTER: "fake",
    MAILBRIDGE_FAKE_ARRIVAL_SECONDS: "1",
  };
  if (!options.desktopBootstrap) {
    return NodeChildProcess.spawn(process.execPath, [options.serverEntry], {
      env: { ...env, MAILBRIDGE_PORT: String(port), MAILBRIDGE_TOKEN: token },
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

async function main(): Promise<void> {
  const options = readOptions(process.argv.slice(2));
  const port = await freePort();
  const token = NodeCrypto.randomBytes(24).toString("base64url");
  const origin = `http://127.0.0.1:${port}`;
  const child = startServer(options, port, token);
  console.log(
    `server ${NodePath.basename(options.serverEntry)} pid ${child.pid}, ${options.desktopBootstrap ? "desktop bootstrap" : "environment"} config`,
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
    await Effect.runPromise(
      exercise.pipe(Effect.scoped, Effect.provide(makeClientLayer(makeSocketUrl(origin, token)))),
    );
  } finally {
    if (child.pid !== undefined) process.kill(child.pid, "SIGTERM");
  }
  const failed = results.filter((result) => !result.passed);
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
