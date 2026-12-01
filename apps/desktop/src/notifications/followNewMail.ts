import {
  MAIL_METHODS,
  type Account,
  type AccountNotFoundError,
  type InvalidCursorError,
  type MailboxNotFoundError,
  type MailStoreUnavailableError,
  type ConversationId,
  type Mailbox,
  type MailChange,
  type MailRpcGroup,
  type MessageKey,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { RpcClient, RpcClientError } from "effect/rpc";

import {
  type MailboxContext,
  mailboxContextOf,
  messageNotification,
  SUMMARY_ID_PREFIX,
  summaryNotification,
  takeArrivals,
} from "./newMailRules.ts";
import type { NotifiedLedger } from "./notifiedLedger.ts";
import type { NotificationTarget, Notifier } from "./notifier.ts";

/** How many of the newest inbox messages are read after each change. */
export const INBOX_READ_LIMIT = 100;
const RESUBSCRIBE_DELAY = "2 seconds";
const MAX_SEEN = 5000;

/** New mail is gathered until none has come for `quiet`, or for `longest` at most. */
export interface BurstTiming {
  readonly quietMillis: number;
  readonly longestMillis: number;
}

export const FRESH_TIMING: BurstTiming = { quietMillis: 1500, longestMillis: 5000 };
export const LATE_TIMING: BurstTiming = { quietMillis: 10_000, longestMillis: 60_000 };

export type NewMailReadError =
  | RpcClientError.RpcClientError
  | MailStoreUnavailableError
  | MailboxNotFoundError
  | AccountNotFoundError
  | InvalidCursorError;

/** The mail the follower reads: the store's change stream and the list queries the app uses. */
export interface NewMailSource {
  readonly changes: Stream.Stream<MailChange, NewMailReadError>;
  /** The newest `INBOX_READ_LIMIT` messages of the unified inbox, newest first. */
  readonly readInbox: Effect.Effect<ReadonlyArray<MessageSummary>, NewMailReadError>;
  readonly readAccounts: Effect.Effect<ReadonlyArray<Account>, NewMailReadError>;
  readonly readMailboxes: Effect.Effect<ReadonlyArray<Mailbox>, NewMailReadError>;
}

/** The follower's reads over a connection to the server, the same queries the list makes. */
export function newMailSourceOf(
  client: RpcClient.FromGroup<typeof MailRpcGroup, RpcClientError.RpcClientError>,
): NewMailSource {
  return {
    changes: client[MAIL_METHODS.changesSubscribe]({}),
    readInbox: client[MAIL_METHODS.messagesList]({
      scope: { _tag: "unifiedInbox" },
      limit: INBOX_READ_LIMIT,
    }).pipe(Effect.map((page) => page.messages)),
    readAccounts: client[MAIL_METHODS.accountsList]({}),
    readMailboxes: client[MAIL_METHODS.mailboxesList]({}),
  };
}

export interface NewMailOptions {
  readonly source: NewMailSource;
  readonly notifier: Notifier;
  readonly ledger: NotifiedLedger;
  /** Whether the conversation is open in a window that is in front. */
  readonly isInFront: (conversationId: ConversationId) => boolean;
  readonly open: (target: NotificationTarget) => void;
  readonly freshTiming?: BurstTiming;
  readonly lateTiming?: BurstTiming;
}

interface Posted {
  readonly id: string;
  readonly receivedAt: number;
}

function needsLook(change: MailChange): boolean {
  if (change._tag !== "changed") return true;
  if (change.accountsChanged) return true;
  return change.messageIds.length > 0 || change.removedMessageIds.length > 0;
}

const gatherBurst = Effect.fn("desktop.newMail.gatherBurst")(function* (
  queue: Queue.Queue<MessageSummary>,
  timing: BurstTiming,
) {
  const burst = [yield* Queue.take(queue)];
  const startedAt = yield* Clock.currentTimeMillis;
  let gathering = true;
  while (gathering) {
    const remaining = timing.longestMillis - ((yield* Clock.currentTimeMillis) - startedAt);
    if (remaining <= 0) break;
    const wait = Duration.millis(Math.min(timing.quietMillis, remaining));
    const next = yield* Queue.take(queue).pipe(Effect.timeoutOption(wait));
    if (Option.isSome(next)) burst.push(next.value);
    else gathering = false;
  }
  return burst;
});

/**
 * Posts a notification for each new email in the inbox while Mailbridge runs, following the
 * store's change stream; the rules are in DESIGN.md under "New-mail notifications". Whatever is in
 * the inbox at the first read is already there and never notifies. Mail that arrives together is
 * gathered: one email notifies as itself, several as one notification saying how many.
 */
export const followNewMail = Effect.fn("desktop.followNewMail")(function* (
  options: NewMailOptions,
) {
  const { source, notifier, ledger } = options;
  const freshQueue = yield* Queue.unbounded<MessageSummary>();
  const lateQueue = yield* Queue.unbounded<MessageSummary>();
  const posted = new Map<MessageKey, Posted>();
  let seen: Set<MessageKey> | null = null;
  let context: MailboxContext | null = null;
  let summaries = 0;

  const postBurst = Effect.fn("desktop.newMail.postBurst")(function* (
    burst: ReadonlyArray<MessageSummary>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    ledger.add(burst.map((message) => message.key));
    const [only] = burst;
    if (burst.length === 1 && only !== undefined) {
      const notification = messageNotification(only);
      posted.set(only.key, { id: notification.id, receivedAt: Date.parse(only.receivedAt) });
      notifier.post(notification, () => {
        posted.delete(only.key);
        options.open(notification.target);
      });
      return;
    }
    summaries += 1;
    const notification = summaryNotification(burst, `${SUMMARY_ID_PREFIX}${now}-${summaries}`);
    notifier.post(notification, () => options.open(notification.target));
  });

  const keepPosting = (queue: Queue.Queue<MessageSummary>, timing: BurstTiming) =>
    gatherBurst(queue, timing).pipe(Effect.flatMap(postBurst), Effect.forever);

  const withdrawSettled = (inbox: ReadonlyArray<MessageSummary>) => {
    if (posted.size === 0) return;
    const byKey = new Map(inbox.map((message) => [message.key, message]));
    const oldestRead = inbox.at(-1);
    const coversFrom =
      inbox.length >= INBOX_READ_LIMIT && oldestRead !== undefined
        ? Date.parse(oldestRead.receivedAt)
        : Number.NEGATIVE_INFINITY;
    for (const [key, entry] of posted) {
      const message = byKey.get(key);
      const settled = message === undefined ? entry.receivedAt > coversFrom : message.isRead;
      if (!settled) continue;
      posted.delete(key);
      notifier.withdraw(entry.id);
    }
  };

  const look = Effect.fn("desktop.newMail.look")(function* (refreshContext: boolean) {
    if (context === null || refreshContext) {
      const [accounts, mailboxes] = yield* Effect.all([source.readAccounts, source.readMailboxes]);
      context = mailboxContextOf(accounts, mailboxes);
    }
    const inbox = yield* source.readInbox;
    if (seen === null) {
      seen = new Set(inbox.map((message) => message.key));
      return;
    }
    const arrivals = takeArrivals({
      inbox,
      seen,
      context,
      wasNotified: ledger.has,
      isInFront: options.isInFront,
      nowMillis: yield* Clock.currentTimeMillis,
    });
    withdrawSettled(inbox);
    if (seen.size > MAX_SEEN) seen = new Set(inbox.map((message) => message.key));
    yield* Queue.offerAll(freshQueue, arrivals.fresh);
    yield* Queue.offerAll(lateQueue, arrivals.late);
  });

  yield* Effect.forkScoped(keepPosting(freshQueue, options.freshTiming ?? FRESH_TIMING));
  yield* Effect.forkScoped(keepPosting(lateQueue, options.lateTiming ?? LATE_TIMING));

  const followChanges = source.changes.pipe(
    Stream.filter(needsLook),
    Stream.runForEach((change) =>
      look(change._tag !== "changed" || change.accountsChanged).pipe(
        Effect.catch((error) => Effect.logWarning("New mail could not be read.", error)),
      ),
    ),
  );
  return yield* followChanges.pipe(
    Effect.catch((error) => Effect.logWarning("New-mail notifications lost the store.", error)),
    Effect.andThen(Effect.sleep(RESUBSCRIBE_DELAY)),
    Effect.forever,
  );
});
