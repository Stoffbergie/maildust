import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { ConversationSummary } from "@mailbridge/contracts";
import { useState } from "react";

import { shortAccountNames } from "~/lib/accountNames";
import { registerListReveal } from "~/lib/listReveal";
import { mailboxName } from "~/lib/mailboxOrder";
import { loadMore, refreshList, visibleListFamily } from "~/state/lists";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import { type ListKey, PLACE_NAMES, listSourceFromKey, locationOf } from "~/state/scopes";
import { currentListKeyAtom, resolvedSelectionAtom } from "~/state/selection";

import { ConversationRow, ROW_HEIGHT } from "./ConversationRow";
import { EmptyState } from "./EmptyState";
import { ListBanners } from "./ListBanners";
import { Button } from "./ui/button";

/**
 * The list a key shows once it has something to show. Until a new list has rows or has settled,
 * the previous one stays on screen, so switching splits or refining a search never flashes blank.
 */
function useSettledListKey(listKey: ListKey): ListKey {
  const target = useAtomValue(visibleListFamily(listKey));
  const [shown, setShown] = useState(listKey);
  const settled = target.status !== "loading" || target.rows.length > 0;
  if (shown !== listKey && settled) setShown(listKey);
  return shown;
}

function SkeletonRows() {
  return (
    <div
      className="flex flex-col opacity-100 transition-opacity delay-200 duration-150 starting:opacity-0"
      aria-hidden="true"
    >
      {[52, 64, 44, 70, 58, 48, 66, 54].map((width) => (
        <div key={width} className="flex h-10 items-center gap-3 px-3">
          <span className="w-2" />
          <span className="size-5 rounded-full bg-foreground/[0.06]" />
          <span className="h-2.5 w-36 rounded bg-foreground/[0.07]" />
          <span className="h-2.5 rounded bg-foreground/[0.05]" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

function useAccountLabels(listKey: ListKey) {
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const source = listSourceFromKey(listKey);
  if (everyAccount.length < 2) return null;
  if (source._tag === "scope" || source.scopeKey !== null) {
    const location = locationOf(source.scopeKey ?? "inbox");
    const spansAccounts = location._tag === "place" && location.accountId === null;
    const searchSpansAccounts = source._tag === "search" && source.scopeKey === null;
    if (!spansAccounts && !searchSpansAccounts) return null;
  }
  return shortAccountNames(everyAccount);
}

function useEmptyPlaceName(listKey: ListKey): string {
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const source = listSourceFromKey(listKey);
  if (source._tag === "search" || source.scopeKey === null) return "";
  const location = locationOf(source.scopeKey);
  if (location._tag === "mailbox") {
    const mailbox = allMailboxes.find((candidate) => candidate.id === location.mailboxId);
    return mailbox === undefined ? "This mailbox" : mailboxName(mailbox);
  }
  const place = PLACE_NAMES[location.place];
  if (location.accountId === null) return place;
  const names = shortAccountNames(everyAccount);
  return `${place} in ${names.get(location.accountId) ?? "this account"}`;
}

function ListBody({ listKey }: { readonly listKey: ListKey }) {
  const list = useAtomValue(visibleListFamily(listKey));
  const resolved = useAtomValue(resolvedSelectionAtom);
  const focusedId = resolved.listKey === listKey ? (resolved.focus?.conversationId ?? null) : null;
  const picked = resolved.listKey === listKey ? resolved.picked : null;
  const accountNames = useAccountLabels(listKey);
  const placeName = useEmptyPlaceName(listKey);
  const [atTop, setAtTop] = useState(true);
  const [initialIndex] = useState(() => {
    const index = resolved.listKey === listKey ? resolved.focusIndex : -1;
    return index > 8 ? index - 4 : 0;
  });

  if (list.rows.length === 0) {
    if (list.status === "loading") return <SkeletonRows />;
    if (list.status === "failed") {
      return (
        <EmptyState
          title="Couldn't load this list"
          body={list.error instanceof Error ? list.error.message : "The mail engine did not answer."}
        >
          <Button size="sm" onClick={() => void refreshList(listKey)}>
            Try again
          </Button>
        </EmptyState>
      );
    }
    return <EmptyState listKey={listKey} placeName={placeName} />;
  }

  return (
    <div
      className="relative min-h-0 flex-1"
      role="listbox"
      aria-multiselectable="true"
      aria-label="Conversations"
      data-list-key={listKey}
    >
      <LegendList<ConversationSummary>
        ref={(legend: LegendListRef | null) => {
          if (legend === null) return;
          registerListReveal((index) =>
            void legend.scrollIndexIntoView({ index, animated: false, viewportMargin: { start: 120, end: 120 } }),
          );
          return () => registerListReveal(null);
        }}
        className="no-scrollbar h-full"
        contentContainerStyle={{ paddingTop: 4, paddingBottom: 24 }}
        data={list.rows}
        initialScrollIndex={initialIndex}
        keyExtractor={(row) => row.conversationId}
        getFixedItemSize={() => ROW_HEIGHT}
        estimatedItemSize={ROW_HEIGHT}
        drawDistance={ROW_HEIGHT * 10}
        recycleItems
        maintainVisibleContentPosition={{ data: !atTop, size: true }}
        onScroll={(event) => {
          const nowAtTop = event.nativeEvent.contentOffset.y <= 4;
          if (nowAtTop !== atTop) setAtTop(nowAtTop);
        }}
        onEndReached={() => void loadMore(listKey)}
        onEndReachedThreshold={2}
        extraData={[focusedId, picked, accountNames]}
        renderItem={({ item }) => (
          <ConversationRow
            row={item}
            focused={item.conversationId === focusedId}
            picked={picked?.has(item.conversationId) ?? false}
            accountLabel={accountNames?.get(item.latest.accountId) ?? null}
          />
        )}
      />
    </div>
  );
}

/** The list column: whatever stops Mailbridge being fully live, then the conversations. */
export function ConversationList() {
  const listKey = useAtomValue(currentListKeyAtom);
  const shownKey = useSettledListKey(listKey);
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1040px] flex-col px-6">
      <ListBanners />
      <ListBody key={shownKey} listKey={shownKey} />
    </div>
  );
}
