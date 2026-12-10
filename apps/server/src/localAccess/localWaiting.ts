import {
  LOCAL_MAX_PAGE,
  LocalAccessError,
  LocalCaller,
  LOCAL_WAIT_DEFAULT_SECONDS,
  type LocalWait,
  type LocalWaitChange,
  type LocalWaitInput,
  type MailboxId,
  type MessageKey,
  type MessageSummary,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import * as Triage from "../snooze/Triage.ts";
import * as MailStore from "../store/MailStore.ts";
import { LocalChanges } from "./LocalChanges.ts";
import { LocalHandles, conversationEntry, mailboxEntry } from "./LocalHandles.ts";
import { LocalConnections } from "./LocalConnections.ts";
import { formatAddress, ownerTime, snoozeStatusOf, unauthorized } from "./localScope.ts";

const MAX_KEYS_READ = 200;

interface Changed {
  readonly message: MessageSummary;
  /** Its inbox when it is in one, by mailbox or Gmail label, else the mailbox it is in. */
  readonly mailboxId: MailboxId;
}

/** Waits for mail in the caller's accounts to change, from a mark on, for a bounded time. */
export const makeLocalWaiting = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const triage = yield* Triage.Triage;
  const handles = yield* LocalHandles;
  const changes = yield* LocalChanges;
  const connections = yield* LocalConnections;

  /**
   * The accounts the connection may use now: a wait can last two minutes, so a revoke or a
   * narrowed scope applies before it returns anything.
   */
  const stillAllowed = Effect.gen(function* () {
    const caller = yield* LocalCaller;
    const current = (yield* connections.list).connections.find(
      (connection) => connection.id === caller.id,
    );
    if (current === undefined) return yield* unauthorized;
    if (!current.groups.includes("read")) {
      return yield* new LocalAccessError({
        code: "notPermitted",
        detail: "This connection may no longer read.",
        next: "Ask the owner to allow it in Maildust.",
      });
    }
    return new Set<string>(current.accountIds);
  });

  const markOf = (sequence: number) => `${changes.boot}.${sequence}`;

  /** The sequence a mark stands for, or undefined when it is from before a restart. */
  const sequenceOf = Effect.fn("LocalAccess.waitSequence")(function* (after: string | undefined) {
    if (after === undefined) return yield* changes.current;
    const [boot, sequence] = after.split(".");
    if (boot !== changes.boot) return undefined;
    return Number(sequence);
  });

  /** The changed conversations in the caller's accounts, newest first, by their newest change. */
  const changedConversations = Effect.fn("LocalAccess.changedConversations")(function* (
    keys: ReadonlyArray<MessageKey>,
    allowed: ReadonlySet<string>,
  ) {
    const changedKeys = [...new Set(keys.toReversed())];
    const newestKeys = changedKeys.slice(0, MAX_KEYS_READ);
    const mailboxes = yield* store.listMailboxes;
    const roleOf = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox.role]));
    const inboxOf = (copy: MessageSummary) =>
      [copy.mailboxId, ...copy.labels].find((mailboxId) => roleOf.get(mailboxId) === "inbox");
    const byConversation = new Map<string, Changed>();
    for (const key of newestKeys) {
      const copies = yield* store.findMessagesByKey(key);
      const visible = copies.filter((copy) => allowed.has(copy.accountId));
      const message = visible.find((copy) => inboxOf(copy) !== undefined) ?? visible[0];
      if (message === undefined) continue;
      const existing = byConversation.get(message.conversationId);
      if (existing !== undefined && existing.message.receivedAt >= message.receivedAt) continue;
      const mailboxId = inboxOf(message) ?? message.mailboxId;
      byConversation.set(message.conversationId, { message, mailboxId });
    }
    const found = [...byConversation.values()].sort((left, right) =>
      right.message.receivedAt.localeCompare(left.message.receivedAt),
    );
    const shown = found.slice(0, LOCAL_MAX_PAGE);
    const remembered = yield* handles.remember(
      shown.flatMap(({ message, mailboxId }) => [
        conversationEntry({ conversationId: message.conversationId, keys: [message.key] }),
        mailboxEntry({ accountId: message.accountId, id: mailboxId }),
      ]),
    );
    const snoozeMarks = yield* triage.snoozeMarksFor(
      shown.map(({ message }) => message.conversationId),
    );
    const conversations = shown.map(({ message, mailboxId }, index): LocalWaitChange => {
      const role = roleOf.get(mailboxId) ?? "other";
      const snooze = snoozeStatusOf(snoozeMarks.get(message.conversationId));
      return {
        conversation: remembered[index * 2] ?? "",
        accountId: message.accountId,
        mailbox: remembered[index * 2 + 1] ?? "",
        ...(role === "other" ? {} : { role }),
        subject: message.subject,
        from: formatAddress(message.from),
        at: ownerTime(message.receivedAt),
        ...(!message.isRead ? { unread: true as const } : {}),
        ...(message.isFlagged ? { flagged: true as const } : {}),
        ...(snooze === undefined ? {} : { snooze }),
      };
    });
    const more = found.length > shown.length || changedKeys.length > newestKeys.length;
    return { conversations, more };
  });

  const wait = Effect.fn("LocalAccess.wait")(function* (input: LocalWaitInput) {
    const seconds = input.seconds ?? LOCAL_WAIT_DEFAULT_SECONDS;
    const deadline = (yield* Clock.currentTimeMillis) + seconds * 1_000;
    const start = yield* sequenceOf(input.after);
    const ended = (sequence: number, ending: Partial<LocalWait>): LocalWait => ({
      changes: [],
      mark: markOf(sequence),
      ...ending,
    });
    if (start === undefined) return ended(yield* changes.current, { missed: true });
    let sequence = start;
    while (true) {
      const since = yield* changes.since(sequence);
      if (since.missed) return ended(since.sequence, { missed: true });
      sequence = since.sequence;
      const allowedBefore = yield* stillAllowed;
      const found = yield* changedConversations(since.keys, allowedBefore);
      const allowedNow = yield* stillAllowed;
      const shown = found.conversations.filter((change) => allowedNow.has(change.accountId));
      if (shown.length > 0 || found.more) {
        return ended(sequence, {
          changes: shown,
          ...(found.more ? { more: true as const } : {}),
        });
      }
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0) return ended(sequence, { timedOut: true });
      yield* changes.after(sequence).pipe(Effect.timeoutOption(Duration.millis(left)));
    }
  });

  return { wait };
});
