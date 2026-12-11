import type { AccountId, ConversationSummary } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { displayName } from "../lib/addresses";
import { visibleListFamily } from "./lists";
import { accounts } from "./mailData";
import { accountNamesAtom } from "./places";
import { currentScopeAtom, listKeyFor } from "./scopes";
import {
  effectiveAutomatedOf,
  isSearching,
  searchAtom,
  toggleAccountFilter,
  toggleAttachmentFilter,
  toggleAutomatedFilter,
  toggleSenderFilter,
  toggleUnreadFilter,
} from "./search";

const MAX_SENDER_CHIPS = 3;
const MAX_ACCOUNT_CHIPS = 2;

export interface SearchChip {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly toggle: () => void;
}

function rankedSenders(rows: ReadonlyArray<ConversationSummary>) {
  const counts = new Map<string, { readonly name: string; count: number }>();
  for (const row of rows) {
    for (const participant of row.participants) {
      if (!participant.address.includes("@")) continue;
      const entry = counts.get(participant.address) ?? {
        name: displayName(participant),
        count: 0,
      };
      entry.count += 1;
      counts.set(participant.address, entry);
    }
  }
  return [...counts.entries()]
    .toSorted((left, right) => right[1].count - left[1].count)
    .map(([address, entry]) => ({ address, name: entry.name }));
}

function rankedAccounts(rows: ReadonlyArray<ConversationSummary>): ReadonlyArray<AccountId> {
  const counts = new Map<AccountId, number>();
  for (const row of rows)
    counts.set(row.latest.accountId, (counts.get(row.latest.accountId) ?? 0) + 1);
  return [...counts.entries()]
    .toSorted((left, right) => right[1] - left[1])
    .map(([accountId]) => accountId);
}

/**
 * The narrowing chips above search results, numbered in this order for the 1 to 9 keys. Senders
 * and accounts come from the results before any narrowing, so the chips stay put while they stack.
 */
export const searchChipsAtom = Atom.make((get): ReadonlyArray<SearchChip> => {
  const search = get(searchAtom);
  if (!isSearching(search)) return [];
  const automated = effectiveAutomatedOf(search);
  const scopeKey = get(currentScopeAtom);
  const baseKey = listKeyFor({
    _tag: "search",
    query: search.query,
    scopeKey: search.everywhere ? null : scopeKey,
    filters: search.query === "" && automated !== null ? { automated } : {},
  });
  const baseRows = get(visibleListFamily(baseKey)).rows;
  const everyAccount = get(accounts.atom).value ?? [];
  const names = get(accountNamesAtom);
  const senders = rankedSenders(baseRows).slice(0, MAX_SENDER_CHIPS);
  for (const address of search.senders) {
    if (!senders.some((sender) => sender.address === address)) {
      senders.push({ address, name: address });
    }
  }
  const accountIds =
    everyAccount.length > 1 ? rankedAccounts(baseRows).slice(0, MAX_ACCOUNT_CHIPS) : [];
  if (search.accountId !== null && !accountIds.includes(search.accountId)) {
    accountIds.push(search.accountId);
  }
  const accountId = search.accountId;
  return [
    {
      id: "people",
      label: "People",
      active: automated === false,
      toggle: () => toggleAutomatedFilter(false),
    },
    {
      id: "automated",
      label: "Automated",
      active: automated === true,
      toggle: () => toggleAutomatedFilter(true),
    },
    {
      id: "attachments",
      label: "Has attachment",
      active: search.hasAttachment,
      toggle: toggleAttachmentFilter,
    },
    {
      id: "unread",
      label: "Unread",
      active: search.unread,
      toggle: toggleUnreadFilter,
    },
    ...senders.map((sender) => ({
      id: `sender:${sender.address}`,
      label: `From ${sender.name}`,
      active: search.senders.includes(sender.address),
      toggle: () => toggleSenderFilter(sender.address),
    })),
    ...accountIds.map((id) => ({
      id: `account:${id}`,
      label: `In ${names.get(id) ?? "account"}`,
      active: accountId === id,
      toggle: () => toggleAccountFilter(id),
    })),
  ];
});
