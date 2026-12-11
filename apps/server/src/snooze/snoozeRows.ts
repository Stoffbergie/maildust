import type { AccountId, ConversationSummary, ListScope } from "@maildust/contracts";
import * as Effect from "effect/Effect";

import * as MailStore from "../store/MailStore.ts";
import type { SnoozeEntry } from "./Snoozes.ts";

export interface ResolvedEntry {
  readonly entry: SnoozeEntry;
  /** The entry's conversations as rows of the scope; empty when none of it is there now. */
  readonly rows: ReadonlyArray<ConversationSummary>;
  /**
   * Whether `rows` came from the requested inbox scope rather than a Sent/Archive fallback for a
   * `noReply` follow-up reminder.
   */
  readonly fromInbox: boolean;
}

function accountOfScope(scope: ListScope): AccountId | undefined {
  if (scope._tag === "unifiedInbox" || scope._tag === "mailbox") return undefined;
  return scope.accountId;
}

/**
 * Finds each entry's conversations by their keys, as rows of the scope, in two store reads.
 * Follow-up reminders (`noReply`) live on sent or settled threads outside the inbox, so when no
 * inbox copy exists they fall back to Sent and Archive rows so they still show in Snoozed and
 * return to Inbox when due.
 */
export const resolveEntries = Effect.fn("snooze.resolveEntries")(function* (
  entries: ReadonlyArray<SnoozeEntry>,
  scope: ListScope,
) {
  if (entries.length === 0) return [];
  const store = yield* MailStore.MailStore;
  const groups = yield* store.conversationIdsForKeys(entries.map((entry) => entry.keys));
  const conversationIds = [...new Set(groups.flat())];
  const rows = yield* store.conversationsByIds(scope, conversationIds);
  const byId = new Map(rows.map((row) => [row.conversationId, row]));

  const missingNoReplyIds = new Set<ConversationSummary["conversationId"]>();
  entries.forEach((entry, index) => {
    if (entry.reason._tag !== "noReply") return;
    for (const conversationId of groups[index] ?? []) {
      if (!byId.has(conversationId)) missingNoReplyIds.add(conversationId);
    }
  });

  const fallbackById = new Map<ConversationSummary["conversationId"], ConversationSummary>();
  if (missingNoReplyIds.size > 0) {
    const accountId = accountOfScope(scope);
    const sentScope: ListScope =
      accountId === undefined
        ? { _tag: "place", role: "sent" }
        : { _tag: "place", role: "sent", accountId };
    const sentRows = yield* store.conversationsByIds(sentScope, [...missingNoReplyIds]);
    for (const row of sentRows) fallbackById.set(row.conversationId, row);

    const stillMissing = [...missingNoReplyIds].filter((id) => !fallbackById.has(id));
    if (stillMissing.length > 0) {
      const archiveScope: ListScope =
        accountId === undefined
          ? { _tag: "place", role: "archive" }
          : { _tag: "place", role: "archive", accountId };
      const archiveRows = yield* store.conversationsByIds(archiveScope, stillMissing);
      for (const row of archiveRows) fallbackById.set(row.conversationId, row);
    }
  }

  return entries.map((entry, index): ResolvedEntry => {
    const inboxFound = (groups[index] ?? []).flatMap((conversationId) => {
      const row = byId.get(conversationId);
      return row === undefined ? [] : [row];
    });
    if (inboxFound.length > 0 || entry.reason._tag !== "noReply") {
      return { entry, rows: inboxFound, fromInbox: inboxFound.length > 0 };
    }
    const fallbackFound = (groups[index] ?? []).flatMap((conversationId) => {
      const row = fallbackById.get(conversationId);
      return row === undefined ? [] : [row];
    });
    return { entry, rows: fallbackFound, fromInbox: false };
  });
});
