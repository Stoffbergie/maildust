import type {
  ConversationPage,
  ListConversationsInput,
  MailboxId,
  MailChange,
  MessageKey,
  MessageRef,
  MessageSummary,
} from "@mailbridge/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as MailController from "../controller/MailController.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";
import { BlockList } from "./BlockList.ts";

/** How many of the newest inbox messages each pass looks at. */
const INBOX_READ_LIMIT = 100;
/** The most messages one pass moves to Trash. */
const PASS_LIMIT = 10;
const MAX_REMEMBERED = 5000;

/**
 * Keeps mail from blocked senders out of the inbox. New mail from a blocked address that reaches
 * an inbox after it was blocked is moved to Trash through the controller, the same path and lock
 * a delete takes, one message at a time. Once Mail's turn has come the message is checked again,
 * and it is left alone when its sender was unblocked or it is no longer in an inbox. It is left out
 * of inbox lists while that happens.
 */
export class BlockedMail extends Context.Service<
  BlockedMail,
  {
    readonly hideFromInbox: (
      input: ListConversationsInput,
      page: ConversationPage,
    ) => Effect.Effect<ConversationPage>;
  }
>()("@mailbridge/server/blocking/BlockedMail") {}

function isInboxScope(input: ListConversationsInput): boolean {
  if (input.scope._tag === "unifiedInbox") return true;
  return input.scope._tag === "place" && input.scope.role === "inbox";
}

function isBlockedArrival(message: MessageSummary, blocked: ReadonlyMap<string, number>): boolean {
  const since = blocked.get(message.from.address.toLowerCase());
  if (since === undefined) return false;
  return Date.parse(message.receivedAt) > since;
}

function wantsPass(change: MailChange): boolean {
  if (change._tag !== "changed") return true;
  return change.messageIds.length > 0;
}

const make = Effect.gen(function* () {
  const blockList = yield* BlockList;
  const store = yield* MailStore.MailStore;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const controller = yield* MailController.MailController;
  let failed = new Set<MessageKey>();
  let attempted = new Set<MessageKey>();

  const remember = (keys: ReadonlyArray<MessageKey>, into: Set<MessageKey>): Set<MessageKey> => {
    const next = into.size > MAX_REMEMBERED ? new Set<MessageKey>() : into;
    for (const key of keys) next.add(key);
    return next;
  };

  const inboxIdsNow = Effect.map(
    store.listMailboxes,
    (mailboxes) =>
      new Set(mailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id)),
  );

  /** Whether the message is still in an inbox and its sender still blocked, the block list read last. */
  const readDue = Effect.fn("BlockedMail.readDue")(function* (message: MessageSummary) {
    const [found] = yield* store.resolveMessages([
      { id: message.id, key: message.key, mailboxId: message.mailboxId },
    ]);
    if (found === undefined || Option.isNone(found)) return false;
    const inboxIds = yield* inboxIdsNow;
    const now = found.value;
    const inInbox = inboxIds.has(now.mailboxId) || now.labels.some((label) => inboxIds.has(label));
    if (!inInbox) return false;
    return isBlockedArrival(message, yield* blockList.blockedSince);
  });

  /**
   * The check made in Mail's turn. A lookup that fails is not a reason to skip: it answers false
   * so nothing moves, and marks the attempt as failed so the mail shows again and is retried.
   */
  const stillDue = Effect.fn("BlockedMail.stillDue")(function* (
    message: MessageSummary,
    lookup: { failed: boolean },
  ) {
    const due = yield* Effect.result(readDue(message));
    if (due._tag === "Success") return due.success;
    lookup.failed = true;
    yield* Effect.logWarning("Mail from a blocked sender could not be checked again.", due.failure);
    return false;
  });

  const moveToTrash = Effect.fn("BlockedMail.moveToTrash")(function* (
    message: MessageSummary,
    inboxIds: ReadonlySet<MailboxId>,
  ) {
    const ref: MessageRef = {
      id: message.id,
      key: message.key,
      mailboxId: message.labels.find((label) => inboxIds.has(label)) ?? message.mailboxId,
    };
    const lookup = { failed: false };
    const result = yield* controller
      .apply(
        { action: { _tag: "trash" }, messages: [ref] },
        { stillWanted: stillDue(message, lookup) },
      )
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Mail from a blocked sender could not be moved to Trash.", error).pipe(
            Effect.as(null),
          ),
        ),
      );
    const outcome = result?.outcomes[0];
    if (outcome?._tag === "applied") {
      yield* Effect.logDebug("Moved mail from a blocked sender to Trash.");
      return;
    }
    const confirmedSkip = outcome?._tag === "failed" && outcome.reason === "notFound";
    if (confirmedSkip && !lookup.failed) {
      yield* Effect.logDebug("Mail from a blocked sender was no longer due; it was left alone.");
      return;
    }
    failed = remember([message.key], failed);
    attempted.delete(message.key);
    yield* Effect.logWarning(
      "Mail from a blocked sender was left where it is, to try again later.",
      {
        reason: outcome?._tag === "failed" ? outcome.reason : "unavailable",
        lookupFailed: lookup.failed,
      },
    );
  });

  const pass = Effect.gen(function* () {
    const blocked = yield* blockList.blockedSince;
    if (blocked.size === 0) return;
    const [page, inboxIds] = yield* Effect.all([
      store.listMessages({ scope: { _tag: "unifiedInbox" }, limit: INBOX_READ_LIMIT }),
      inboxIdsNow,
    ]);
    const due = page.messages
      .filter((message) => isBlockedArrival(message, blocked) && !attempted.has(message.key))
      .slice(0, PASS_LIMIT);
    if (due.length === 0) return;
    attempted = remember(
      due.map((message) => message.key),
      attempted,
    );
    for (const message of due) yield* moveToTrash(message, inboxIds);
  });

  yield* watcher.changes.pipe(
    Stream.filter(wantsPass),
    Stream.runForEach(() =>
      pass.pipe(
        Effect.catch((error) =>
          Effect.logWarning("The inbox could not be checked for blocked senders.", error),
        ),
      ),
    ),
    Effect.forkScoped,
  );

  const hideFromInbox = Effect.fn("BlockedMail.hideFromInbox")(function* (
    input: ListConversationsInput,
    page: ConversationPage,
  ) {
    if (!isInboxScope(input)) return page;
    const blocked = yield* blockList.blockedSince;
    if (blocked.size === 0) return page;
    const conversations = page.conversations.filter(
      (row) => !isBlockedArrival(row.latest, blocked) || failed.has(row.latest.key),
    );
    if (conversations.length === page.conversations.length) return page;
    return { ...page, conversations };
  });

  return BlockedMail.of({ hideFromInbox });
});

export const layer = Layer.effect(BlockedMail, make);
