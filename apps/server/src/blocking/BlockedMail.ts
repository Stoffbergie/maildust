import type {
  ConversationPage,
  ListConversationsInput,
  MailboxId,
  MailChange,
  MessageKey,
  MessageRef,
  MessageSummary,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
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
/** How often one message is tried before it is left in the inbox for good. */
const MAX_ATTEMPTS = 3;
/** The wait after each failed attempt but the last. */
const RETRY_WAITS_MILLIS = [30_000, 5 * 60_000];

interface Failures {
  readonly count: number;
  readonly retryAtMillis: number;
}

/**
 * Keeps mail from blocked senders out of the inbox. New mail from a blocked address that reaches
 * an inbox after it was blocked is moved to Trash through the controller, the same path and lock
 * a delete takes, one message at a time. Once Mail's turn has come the message is checked again,
 * and it is left alone when its sender was unblocked or it is no longer in an inbox. It is left out
 * of inbox lists while that happens. A message that fails shows in the inbox again and is tried at
 * most three times, waiting longer each time, and then left there for good.
 */
export class BlockedMail extends Context.Service<
  BlockedMail,
  {
    readonly hideFromInbox: (
      input: ListConversationsInput,
      page: ConversationPage,
    ) => Effect.Effect<ConversationPage>;
    /** Changes to pass on to clients: an inbox to read again because a message shows in it again. */
    readonly invalidations: Stream.Stream<MailChange>;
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
  const layerScope = yield* Effect.scope;
  const failures = new Map<MessageKey, Failures>();
  let handled = new Set<MessageKey>();
  const wakes = yield* PubSub.unbounded<void>();
  const invalidated = yield* PubSub.unbounded<MailChange>();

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
      handled = remember([message.key], handled);
      yield* Effect.logDebug("Moved mail from a blocked sender to Trash.");
      return;
    }
    const answeredNotFound = outcome?._tag === "failed" && outcome.reason === "notFound";
    if (answeredNotFound && !lookup.failed) {
      const due = yield* Effect.result(readDue(message));
      if (due._tag === "Success" && !due.success) {
        handled = remember([message.key], handled);
        yield* Effect.logDebug("Mail from a blocked sender was no longer due; it was left alone.");
        return;
      }
    }
    yield* recordFailure(message, inboxIds, outcome?._tag === "failed" ? outcome.reason : null);
  });

  /**
   * A failed attempt: the message shows in the inbox again, open inboxes are told to read again,
   * and it is tried again after a growing wait, or left alone for good after the last attempt.
   */
  const recordFailure = Effect.fn("BlockedMail.recordFailure")(function* (
    message: MessageSummary,
    inboxIds: ReadonlySet<MailboxId>,
    reason: string | null,
  ) {
    if (failures.size > MAX_REMEMBERED) failures.clear();
    const count = (failures.get(message.key)?.count ?? 0) + 1;
    const wait = RETRY_WAITS_MILLIS[count - 1];
    const now = yield* Clock.currentTimeMillis;
    if (count >= MAX_ATTEMPTS || wait === undefined) {
      failures.set(message.key, { count, retryAtMillis: Number.POSITIVE_INFINITY });
      yield* Effect.logWarning(
        `Gave up moving mail from a blocked sender to Trash after ${count} attempts; it stays in the inbox.`,
        { reason: reason ?? "unavailable" },
      );
    } else {
      failures.set(message.key, { count, retryAtMillis: now + wait });
      yield* Effect.logWarning("Mail from a blocked sender was left where it is, to try again.", {
        reason: reason ?? "unavailable",
        attempt: count,
        retryInSeconds: wait / 1000,
      });
      yield* Effect.sleep(wait).pipe(
        Effect.andThen(PubSub.publish(wakes, undefined)),
        Effect.forkIn(layerScope),
      );
    }
    yield* PubSub.publish(invalidated, {
      _tag: "changed",
      sequence: 0,
      accountsChanged: false,
      mailboxIds: [...inboxIds],
      messageIds: [message.id],
      removedMessageIds: [],
      messageKeys: [message.key],
    });
  });

  const isReady = (key: MessageKey, nowMillis: number): boolean => {
    if (handled.has(key)) return false;
    const failed = failures.get(key);
    if (failed === undefined) return true;
    return failed.count < MAX_ATTEMPTS && nowMillis >= failed.retryAtMillis;
  };

  const pass = Effect.gen(function* () {
    const blocked = yield* blockList.blockedSince;
    if (blocked.size === 0) return;
    const [page, inboxIds] = yield* Effect.all([
      store.listMessages({ scope: { _tag: "unifiedInbox" }, limit: INBOX_READ_LIMIT }),
      inboxIdsNow,
    ]);
    const now = yield* Clock.currentTimeMillis;
    const due = page.messages
      .filter((message) => isBlockedArrival(message, blocked) && isReady(message.key, now))
      .slice(0, PASS_LIMIT);
    for (const message of due) yield* moveToTrash(message, inboxIds);
  });

  const storeChanges = watcher.changes.pipe(
    Stream.filter(wantsPass),
    Stream.map(() => undefined),
  );
  yield* Stream.merge(storeChanges, Stream.fromPubSub(wakes)).pipe(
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
      (row) => !isBlockedArrival(row.latest, blocked) || failures.has(row.latest.key),
    );
    if (conversations.length === page.conversations.length) return page;
    return { ...page, conversations };
  });

  return BlockedMail.of({ hideFromInbox, invalidations: Stream.fromPubSub(invalidated) });
});

export const layer = Layer.effect(BlockedMail, make);
