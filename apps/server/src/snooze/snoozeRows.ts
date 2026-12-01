import type { ConversationSummary, ListScope } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";

import * as MailStore from "../store/MailStore.ts";
import type { SnoozeEntry } from "./Snoozes.ts";

export interface ResolvedEntry {
  readonly entry: SnoozeEntry;
  /** The entry's conversations as rows of the scope; empty when none of it is there now. */
  readonly rows: ReadonlyArray<ConversationSummary>;
}

/** Finds each entry's conversations by their keys, as rows of the scope, in two store reads. */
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
  return entries.map((entry, index): ResolvedEntry => {
    const found = (groups[index] ?? []).flatMap((conversationId) => {
      const row = byId.get(conversationId);
      return row === undefined ? [] : [row];
    });
    return { entry, rows: found };
  });
});
