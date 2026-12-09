import {
  DEFAULT_PAGE_SIZE,
  InvalidCursorError,
  MessageCursor,
  MessageId,
  type ConversationId,
  type ConversationPage,
  type ConversationSummary,
  type ListConversationsInput,
  type MessageKey,
} from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as MailStore from "../store/MailStore.ts";
import type { SettleEntry } from "./Settles.ts";

const Position = Schema.Struct({ at: Schema.Number, settled: Schema.Boolean, id: Schema.String });
type Position = typeof Position.Type;

const CursorJson = Schema.fromJsonString(Position);
const decodeCursor = Schema.decodeUnknownEffect(CursorJson);
const encodeCursor = Schema.encodeSync(CursorJson);

function positionOf(row: ConversationSummary): Position {
  return {
    at: Date.parse(row.settledAt ?? row.latest.receivedAt),
    settled: row.settledAt !== undefined,
    id: row.latest.id,
  };
}

function comesBefore(left: Position, right: Position): boolean {
  if (left.at !== right.at) return left.at > right.at;
  if (left.settled !== right.settled) return left.settled;
  return Number(left.id) > Number(right.id);
}

function byPosition(left: ConversationSummary, right: ConversationSummary): number {
  return comesBefore(positionOf(left), positionOf(right)) ? -1 : 1;
}

function newestSettleFirst(left: SettleEntry, right: SettleEntry): number {
  return Date.parse(right.settledAt) - Date.parse(left.settledAt);
}

function settlesByKey(entries: ReadonlyArray<SettleEntry>) {
  const byKey = new Map<MessageKey, Array<SettleEntry>>();
  for (const entry of entries) {
    for (const key of entry.keys) {
      const settles = byKey.get(key) ?? [];
      settles.push(entry);
      byKey.set(key, settles);
    }
  }
  return byKey;
}

const resolveSettles = Effect.fn("settled.resolveSettles")(function* (
  entries: ReadonlyArray<SettleEntry>,
  input: ListConversationsInput,
  options: MailStore.InboxStartOptions,
) {
  const store = yield* MailStore.MailStore;
  const holdsSettled = (entry: SettleEntry) => (row: ConversationSummary | undefined) =>
    row !== undefined && row.members.some((member) => entry.keys.includes(member.key));
  const hints = [...new Set(entries.map((entry) => entry.conversationId))];
  const hinted = yield* store.conversationsByIds(input.scope, hints, options);
  const hintedById = new Map(hinted.map((row) => [row.conversationId, row]));
  const unhinted = entries.filter(
    (entry) => !holdsSettled(entry)(hintedById.get(entry.conversationId)),
  );
  if (unhinted.length === 0) return entries.map((entry) => hintedById.get(entry.conversationId));
  const keys = [...new Set(unhinted.flatMap((entry) => entry.keys))];
  const found = yield* store.conversationIdsForKeys(keys.map((key) => [key]));
  const conversationsOfKey = new Map(keys.map((key, index) => [key, found[index] ?? []]));
  const rows = yield* store.conversationsByIds(input.scope, [...new Set(found.flat())], options);
  const byId = new Map([...hinted, ...rows].map((row) => [row.conversationId, row]));
  return entries.map((entry) =>
    [entry.conversationId, ...entry.keys.flatMap((key) => conversationsOfKey.get(key) ?? [])]
      .map((conversationId) => byId.get(conversationId))
      .find(holdsSettled(entry)),
  );
});

/**
 * Settled newest first by when each conversation was settled in Maildust, else by its newest
 * message. A page goes on from where the last row it showed sits and is read afresh, so a
 * conversation that moves between pages may show twice but is never skipped. Run it inside one
 * store snapshot.
 */
export const settledPage = Effect.fn("settled.page")(function* (
  input: ListConversationsInput,
  options: MailStore.InboxStartOptions,
  entries: ReadonlyArray<SettleEntry>,
) {
  const store = yield* MailStore.MailStore;
  const after =
    input.cursor === undefined
      ? null
      : yield* decodeCursor(input.cursor).pipe(Effect.mapError(() => new InvalidCursorError()));
  const limit = input.limit ?? DEFAULT_PAGE_SIZE;
  const resolved = new Map<SettleEntry, ConversationSummary | undefined>();
  const resolve = Effect.fn("settled.resolve")(function* (wanted: ReadonlyArray<SettleEntry>) {
    const missing = wanted.filter((entry) => !resolved.has(entry));
    if (missing.length === 0) return;
    const rows = yield* resolveSettles(missing, input, options);
    missing.forEach((entry, index) => resolved.set(entry, rows[index]));
  });

  const settlesOfKey = settlesByKey(entries);
  const ownersOf = (row: ConversationSummary) => [
    ...new Set(row.members.flatMap((member) => settlesOfKey.get(member.key) ?? [])),
  ];
  const pending = entries
    .filter((entry) => after === null || Date.parse(entry.settledAt) <= after.at)
    .sort(newestSettleFirst);
  const excluded = new Set(options.settledExcluding ?? []);
  const settled: Array<ConversationSummary> = [];
  const shownIds = new Set<ConversationId>();
  const settledAtOf = (index: number) => Date.parse(pending[index]?.settledAt ?? "");
  let examined = 0;
  while (settled.length < limit && examined < pending.length) {
    let end = Math.min(examined + limit - settled.length, pending.length);
    while (end < pending.length && settledAtOf(end) === settledAtOf(end - 1)) end += 1;
    const batch = pending.slice(examined, end);
    examined = end;
    yield* resolve(batch);
    for (const entry of batch) {
      const row = resolved.get(entry);
      if (row === undefined || excluded.has(row.conversationId)) continue;
      if (shownIds.has(row.conversationId)) continue;
      const newer = ownersOf(row).filter(
        (owner) => Date.parse(owner.settledAt) > Date.parse(entry.settledAt),
      );
      yield* resolve(newer);
      if (newer.some((owner) => resolved.get(owner)?.conversationId === row.conversationId)) {
        continue;
      }
      const shown = { ...row, settledAt: entry.settledAt };
      if (!MailStore.matchesListFilter(shown, options)) continue;
      if (after !== null && !comesBefore(after, positionOf(shown))) continue;
      shownIds.add(row.conversationId);
      settled.push(shown);
    }
  }

  settled.sort(byPosition);
  const lastShown = settled.length >= limit ? settled[limit - 1] : undefined;
  const lastSettled = lastShown === undefined ? undefined : positionOf(lastShown);
  const stored: Array<ConversationSummary> = [];
  let cursor =
    after === null
      ? undefined
      : store.cursorAt({
          receivedAt: after.at,
          messageId: after.settled ? null : MessageId.make(after.id),
        });
  let storeDone = false;
  while (stored.length < limit && !storeDone) {
    const page = yield* store.listConversations(
      { scope: input.scope, limit, ...(cursor === undefined ? {} : { cursor }) },
      options,
    );
    const held = new Set<ConversationId>();
    const elsewhere: Array<SettleEntry> = [];
    for (const row of page.conversations) {
      for (const owner of ownersOf(row)) {
        if (owner.conversationId === row.conversationId) held.add(row.conversationId);
        else elsewhere.push(owner);
      }
    }
    yield* resolve(elsewhere);
    for (const owner of elsewhere) {
      const row = resolved.get(owner);
      if (row !== undefined) held.add(row.conversationId);
    }
    for (const row of page.conversations) {
      if (lastSettled !== undefined && !comesBefore(positionOf(row), lastSettled)) {
        storeDone = true;
        break;
      }
      if (!held.has(row.conversationId)) stored.push(row);
    }
    storeDone ||= page.nextCursor === null;
    cursor = page.nextCursor ?? undefined;
  }

  const conversations = [...settled, ...stored].sort(byPosition).slice(0, limit);
  const last = conversations.at(-1);
  const page: ConversationPage = {
    conversations,
    nextCursor:
      conversations.length === limit && last !== undefined
        ? MessageCursor.make(encodeCursor(positionOf(last)))
        : null,
  };
  return page;
});
