import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { MessageSummary } from "@mailbridge/contracts";
import { InboxIcon, SearchXIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { registerListReveal } from "~/lib/listReveal";
import { mailboxName } from "~/lib/mailboxOrder";
import { cn, pluralize } from "~/lib/utils";
import { loadMore, refreshList, visibleListFamily } from "~/state/lists";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts, scopeCounts } from "~/state/mailData";
import {
  FLAGGED_KEY,
  type ListKey,
  type ScopeKey,
  UNIFIED_INBOX_KEY,
  UNREAD_KEY,
  listSourceFromKey,
  mailboxIdFromScopeKey,
} from "~/state/scopes";
import { searchAtom } from "~/state/search";
import { currentListKeyAtom, currentScopeAtom, resolvedSelectionAtom } from "~/state/selection";
import { focusRegionAtom, setFocusRegion } from "~/state/ui";

import { ListBanners } from "./ListBanners";
import { MessageRow, ROW_HEIGHT } from "./MessageRow";
import { SearchField } from "./SearchField";
import { SearchScopeBar } from "./SearchScopeBar";
import { Button } from "./ui/button";

function countsLabel(total: number, unread: number): string {
  if (total === 0) return "";
  if (unread === 0) return pluralize(total, "message");
  return `${pluralize(total, "message")}, ${unread.toLocaleString()} unread`;
}

function useScopeTitle(scopeKey: ScopeKey) {
  const loadedMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const loadedAccounts = useAtomValue(accounts.atom).value ?? [];
  const scopeTotals = useAtomValue(scopeCounts.atom).value;
  const inboxes = loadedMailboxes.filter((mailbox) => mailbox.role === "inbox");
  if (scopeKey === UNIFIED_INBOX_KEY) {
    const unread = inboxes.reduce((total, mailbox) => total + mailbox.unreadCount, 0);
    const total = inboxes.reduce((sum, mailbox) => sum + mailbox.totalCount, 0);
    return { title: "All Inboxes", detail: countsLabel(total, unread) };
  }
  if (scopeKey === FLAGGED_KEY) {
    const total = scopeTotals === null ? "" : `${pluralize(scopeTotals.flagged, "message")} · `;
    return { title: "Flagged", detail: `${total}Across all accounts` };
  }
  if (scopeKey === UNREAD_KEY) {
    const total = scopeTotals === null ? "" : `${pluralize(scopeTotals.unread, "message")} · `;
    return { title: "Unread", detail: `${total}Across all accounts` };
  }
  const mailboxId = mailboxIdFromScopeKey(scopeKey);
  const mailbox = loadedMailboxes.find((candidate) => candidate.id === mailboxId);
  if (mailbox === undefined) return { title: "", detail: "" };
  const account = loadedAccounts.find((candidate) => candidate.id === mailbox.accountId);
  const counts = countsLabel(mailbox.totalCount, mailbox.unreadCount);
  return {
    title: mailboxName(mailbox),
    detail: [account?.name, counts].filter((part) => part !== undefined && part !== "").join(" · "),
  };
}

function ListHeader() {
  const scopeKey = useAtomValue(currentScopeAtom);
  const search = useAtomValue(searchAtom);
  const { title, detail } = useScopeTitle(scopeKey);
  const searching = search.active && search.input.trim() !== "";
  return (
    <>
      <header className="app-drag flex h-[var(--toolbar-height)] shrink-0 items-center gap-3 pr-2.5 pl-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <h1
            className="truncate font-semibold text-[15px] leading-tight tracking-tight"
            data-list-title=""
          >
            {searching ? "Search" : title}
          </h1>
          <p className="truncate text-2xs text-muted-foreground leading-tight">
            {searching ? `“${search.input.trim()}”` : detail}
          </p>
        </div>
        <SearchField />
      </header>
      <SearchScopeBar scopeTitle={title} />
    </>
  );
}

function SkeletonRows() {
  return (
    <div
      className="flex flex-col opacity-100 transition-opacity delay-150 duration-200 starting:opacity-0"
      aria-hidden="true"
    >
      {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
        <div key={row} className="flex h-[70px] flex-col justify-center gap-2 pr-4 pl-7">
          <div className="h-2.5 w-2/5 rounded bg-foreground/[0.07]" />
          <div className="h-2.5 w-4/5 rounded bg-foreground/[0.05]" />
          <div className="h-2.5 w-3/5 rounded bg-foreground/[0.04]" />
        </div>
      ))}
    </div>
  );
}

function ListMessage({
  icon,
  title,
  body,
  children,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly body?: string | undefined;
  readonly children?: React.ReactNode;
}) {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-2 px-8 pb-16 text-center"
      data-list-empty=""
    >
      <div className="text-faint-foreground [&_svg]:size-7 [&_svg]:stroke-[1.5]">{icon}</div>
      <p className="font-medium text-[13px]">{title}</p>
      {body === undefined ? null : <p className="max-w-64 text-muted-foreground text-xs">{body}</p>}
      {children}
    </div>
  );
}

function emptyCopy(listKey: ListKey): { title: string; body: string } {
  const source = listSourceFromKey(listKey);
  if (source._tag === "search") {
    return {
      title: "No results",
      body:
        source.scopeKey === null
          ? `Nothing matches “${source.query}” in any mailbox.`
          : `Nothing matches “${source.query}” here. Try searching all mailboxes.`,
    };
  }
  if (source.scopeKey === FLAGGED_KEY)
    return { title: "No flagged messages", body: "Flag a message to keep it here." };
  if (source.scopeKey === UNREAD_KEY)
    return { title: "All caught up", body: "There are no unread messages." };
  return { title: "No messages", body: "This mailbox is empty." };
}

function ListBody({ listKey }: { readonly listKey: ListKey }) {
  const list = useAtomValue(visibleListFamily(listKey));
  const resolved = useAtomValue(resolvedSelectionAtom);
  const listFocused = useAtomValue(focusRegionAtom) === "list";
  const multipleAccounts = (useAtomValue(accounts.atom).value?.length ?? 0) > 1;
  const accountNames = new Map(
    (useAtomValue(accounts.atom).value ?? []).map((account) => [account.id, account.name]),
  );
  const source = listSourceFromKey(listKey);
  const showAccount =
    multipleAccounts &&
    (source._tag === "search" || mailboxIdFromScopeKey(source.scopeKey) === null);
  const [atTop, setAtTop] = useState(true);

  if (list.messages.length === 0) {
    if (list.status === "loading") return <SkeletonRows />;
    if (list.status === "failed") {
      return (
        <ListMessage
          icon={<TriangleAlertIcon />}
          title="Couldn't load messages"
          body={list.error instanceof Error ? list.error.message : undefined}
        >
          <Button size="sm" className="mt-1" onClick={() => void refreshList(listKey)}>
            Try again
          </Button>
        </ListMessage>
      );
    }
    const copy = emptyCopy(listKey);
    return (
      <ListMessage
        icon={source._tag === "search" ? <SearchXIcon /> : <InboxIcon />}
        title={copy.title}
        body={copy.body}
      />
    );
  }

  return (
    <div
      className="relative min-h-0 flex-1 outline-none"
      role="listbox"
      aria-multiselectable="true"
      aria-label="Messages"
      data-list-key={listKey}
    >
      <LegendList<MessageSummary>
        ref={(list: LegendListRef | null) => {
          if (list === null) return;
          registerListReveal((index) => void list.scrollIndexIntoView({ index, animated: false }));
          return () => registerListReveal(null);
        }}
        className="h-full"
        data={list.messages}
        keyExtractor={(message) => message.id}
        getFixedItemSize={() => ROW_HEIGHT}
        estimatedItemSize={ROW_HEIGHT}
        drawDistance={ROW_HEIGHT * 6}
        recycleItems
        maintainVisibleContentPosition={{ data: !atTop, size: true }}
        onScroll={(event) => {
          const nowAtTop = event.nativeEvent.contentOffset.y <= 4;
          if (nowAtTop !== atTop) setAtTop(nowAtTop);
        }}
        onEndReached={() => void loadMore(listKey)}
        onEndReachedThreshold={1.5}
        extraData={[resolved.selectedIds, listFocused]}
        renderItem={({ item }) => (
          <MessageRow
            message={item}
            selected={resolved.selectedIds.has(item.id)}
            listFocused={listFocused}
            showAccount={showAccount}
            accountName={accountNames.get(item.accountId)}
          />
        )}
        ListFooterComponent={
          list.nextCursor === null ? (
            <div className="h-3" />
          ) : (
            <div
              className={cn("flex h-12 items-center justify-center text-2xs text-faint-foreground")}
            >
              {list.loadingMore ? "Loading more…" : ""}
            </div>
          )
        }
      />
    </div>
  );
}

export function MessageList() {
  const listKey = useAtomValue(currentListKeyAtom);
  return (
    <div className="flex h-full min-h-0 flex-col" onPointerDown={() => setFocusRegion("list")}>
      <ListHeader />
      <ListBanners />
      <ListBody key={listKey} listKey={listKey} />
    </div>
  );
}
