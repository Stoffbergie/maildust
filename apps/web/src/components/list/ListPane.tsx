import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { ConversationSummary } from "@mailbridge/contracts";
import { CheckIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { SEARCH_FIELD_ID, blurActiveElement } from "~/lib/focus";
import { registerListReveal } from "~/lib/listReveal";
import { mailboxName } from "~/lib/mailboxOrder";
import { cn } from "~/lib/utils";
import { startNewMessage } from "~/state/compose";
import { conversationsWithDraftsAtom } from "~/state/draftMarkers";
import { loadMore, refreshList, visibleListFamily } from "~/state/lists";
import { rememberScroll, rememberedScroll } from "~/state/placeMemory";
import { useSeenLine } from "~/state/seenLine";
import { visibleMailboxesAtom } from "~/state/mail";
import { accountNamesAtom } from "~/state/places";
import { type ListKey, PLACE_NAMES, listSourceFromKey, locationOf } from "~/state/scopes";
import { searchAtom, setSearchInput, startSearch } from "~/state/search";
import { searchChipsAtom } from "~/state/searchChips";
import {
  currentListKeyAtom,
  currentScopeAtom,
  finishSearch,
  leaveSearch,
  openConversationAtom,
  resolvedSelectionAtom,
} from "~/state/selection";
import { sidebarCollapsedAtom } from "~/state/ui";

import { WindowBar } from "../sidebar/WindowBar";
import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { ConversationRow, ROW_SLOT_HEIGHT } from "./ConversationRow";
import { ListBanners } from "./ListBanners";

function usePlaceTitle(): { readonly title: string; readonly detail: string | null } {
  const scopeKey = useAtomValue(currentScopeAtom);
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const names = useAtomValue(accountNamesAtom);
  const location = locationOf(scopeKey);
  if (location._tag === "place") return { title: PLACE_NAMES[location.place], detail: null };
  const mailbox = allMailboxes.find((candidate) => candidate.id === location.mailboxId);
  if (mailbox === undefined) return { title: "", detail: null };
  return { title: mailboxName(mailbox), detail: names.get(mailbox.accountId) ?? null };
}

function SearchField() {
  const search = useAtomValue(searchAtom);
  return (
    <input
      id={SEARCH_FIELD_ID}
      autoFocus
      type="search"
      autoComplete="off"
      spellCheck={false}
      placeholder="Search"
      aria-label="Search mail"
      value={search.input}
      onChange={(event) => setSearchInput(event.target.value)}
      onBlur={() => {
        if (search.input.trim() === "") leaveSearch();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          leaveSearch();
          blurActiveElement();
          return;
        }
        if (event.key === "Enter" || event.key === "ArrowDown") {
          event.preventDefault();
          blurActiveElement();
          finishSearch();
        }
      }}
      className="app-no-drag h-7 min-w-0 flex-1 select-text bg-transparent text-title text-fg outline-none placeholder:text-secondary [&::-webkit-search-cancel-button]:hidden"
      data-search-field=""
    />
  );
}

function ListHeader() {
  const searching = useAtomValue(searchAtom).active;
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  const { title, detail } = usePlaceTitle();
  return (
    <header
      className="app-drag flex h-list-header shrink-0 items-center gap-0.5 px-3.5 pt-3 pb-1"
      data-list-header=""
    >
      {collapsed ? <WindowBar placement="list" /> : null}
      {searching ? (
        <SearchField />
      ) : (
        <h1 className={cn("min-w-0 flex-1 truncate text-title text-fg", collapsed && "pl-2")}>
          {title}
          {detail === null ? null : <span className="pl-2 text-muted">{detail}</span>}
        </h1>
      )}
      {searching ? (
        <IconButton
          label="Close search"
          size="header"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            leaveSearch();
            blurActiveElement();
          }}
        >
          <XIcon {...ICON} />
        </IconButton>
      ) : (
        <IconButton label="Search" size="header" onClick={startSearch}>
          <SearchIcon {...ICON} />
        </IconButton>
      )}
      <IconButton label="New message" size="header" primary onClick={startNewMessage}>
        <SquarePenIcon {...ICON} />
      </IconButton>
    </header>
  );
}

/** Narrowing for search results, applied and removed by click or by the 1 to 9 keys. */
function SearchChips() {
  const chips = useAtomValue(searchChipsAtom);
  if (chips.length === 0) return null;
  return (
    <div
      className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto px-6 pt-1 pb-2"
      role="group"
      aria-label="Narrow the search"
      data-search-chips=""
    >
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          aria-pressed={chip.active}
          onPointerDown={(event) => event.preventDefault()}
          onClick={chip.toggle}
          className={cn(
            "flex h-chip shrink-0 items-center gap-1.5 rounded-full px-3 text-ui outline-none",
            chip.active ? "bg-popover-chosen pl-2.5 text-fg" : "bg-soft text-fg-read hover:text-fg",
          )}
          data-search-chip={chip.id}
        >
          {chip.active ? <CheckIcon size={14} strokeWidth={2.2} aria-hidden="true" /> : null}
          <span className="max-w-48 truncate">{chip.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The list a key shows once it has something to show. Until a new list has rows or has settled,
 * the previous one stays on screen, so changing place or refining a search never flashes blank.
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
      data-list-loading=""
    >
      {[62, 48, 70, 54, 66, 44].map((width) => (
        <div key={width} className="mx-2.5 flex h-row-slot flex-col gap-1 px-3.5 pt-1.5">
          <span className="flex items-center gap-2">
            <span className="size-5 rounded-full bg-soft" />
            <span className="h-2.5 w-28 rounded bg-soft" />
          </span>
          <span className="h-2.5 rounded bg-soft" style={{ width: `${width}%` }} />
          <span className="mt-1 h-2.5 w-4/5 rounded bg-faint" />
        </div>
      ))}
    </div>
  );
}

const SEEN_LINE = { seenLine: true } as const;
const SEEN_LINE_HEIGHT = 32;

type ListItem = ConversationSummary | typeof SEEN_LINE;

function isSeenLine(item: ListItem): item is typeof SEEN_LINE {
  return item === SEEN_LINE;
}

/** The line between what arrived since the user last looked at this list and the rest. */
function SeenLine() {
  return (
    <div className="flex h-8 items-center gap-3 px-3.5" data-seen-line="">
      <span className="shrink-0 text-label text-secondary">Already seen</span>
      <span className="h-px flex-1 bg-hairline-strong" />
    </div>
  );
}

/** Where the line goes: before the first row the user had already seen, when some are newer. */
function seenLineIndex(rows: ReadonlyArray<ConversationSummary>, seenAt: number | null): number {
  if (seenAt === null) return -1;
  const index = rows.findIndex((row) => Date.parse(row.latest.receivedAt) <= seenAt);
  return index > 0 ? index : -1;
}

function ListMessage({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-6 pt-3 text-secondary" data-list-message="">
      {children}
    </div>
  );
}

function ListBody({ listKey }: { readonly listKey: ListKey }) {
  const list = useAtomValue(visibleListFamily(listKey));
  const resolved = useAtomValue(resolvedSelectionAtom);
  const openId = useAtomValue(openConversationAtom)?.row.conversationId ?? null;
  const withDrafts = useAtomValue(conversationsWithDraftsAtom);
  const seenAt = useSeenLine(listKey);
  const lineIndex = seenLineIndex(list.rows, seenAt);
  const items: ReadonlyArray<ListItem> =
    lineIndex === -1
      ? list.rows
      : [...list.rows.slice(0, lineIndex), SEEN_LINE, ...list.rows.slice(lineIndex)];
  const ownsSelection = resolved.listKey === listKey;
  const focusedId = ownsSelection ? (resolved.focus?.conversationId ?? null) : null;
  const picked = ownsSelection ? resolved.picked : null;
  const showFocus = picked !== null && picked.size > 0;
  const [initialOffset] = useState(() => {
    const remembered = rememberedScroll(listKey);
    if (remembered !== undefined) return remembered;
    const index = ownsSelection ? resolved.focusIndex : -1;
    return index > 6 ? (index - 3) * ROW_SLOT_HEIGHT : 0;
  });
  const [atTop, setAtTop] = useState(initialOffset <= 4);

  if (list.rows.length === 0) {
    if (list.status === "loading") return <SkeletonRows />;
    if (list.status === "failed") {
      return (
        <ListMessage>
          <p>Couldn't load this list.</p>
          <Button onClick={() => void refreshList(listKey)}>Try again</Button>
        </ListMessage>
      );
    }
    const source = listSourceFromKey(listKey);
    if (source._tag === "search") {
      return (
        <ListMessage>
          <p>No conversation has “{source.query}”.</p>
        </ListMessage>
      );
    }
    return null;
  }

  return (
    <div
      className="relative min-h-0 flex-1"
      role="listbox"
      aria-multiselectable="true"
      aria-label="Conversations"
      data-list-key={listKey}
    >
      <LegendList<ListItem>
        ref={(legend: LegendListRef | null) => {
          if (legend === null) return;
          registerListReveal(
            (index) =>
              void legend.scrollIndexIntoView({
                index: lineIndex !== -1 && index >= lineIndex ? index + 1 : index,
                animated: false,
                viewportMargin: { start: ROW_SLOT_HEIGHT, end: ROW_SLOT_HEIGHT },
              }),
          );
          return () => registerListReveal(null);
        }}
        className="no-scrollbar h-full px-2.5"
        contentContainerStyle={{ paddingBottom: 16 }}
        data={items}
        initialScrollOffset={initialOffset}
        keyExtractor={(item) => (isSeenLine(item) ? "seen-line" : item.conversationId)}
        getItemType={(item) => (isSeenLine(item) ? "seen-line" : "row")}
        getFixedItemSize={(item) => (isSeenLine(item) ? SEEN_LINE_HEIGHT : ROW_SLOT_HEIGHT)}
        estimatedItemSize={ROW_SLOT_HEIGHT}
        drawDistance={ROW_SLOT_HEIGHT * 8}
        recycleItems
        maintainVisibleContentPosition={{ data: !atTop, size: true }}
        onScroll={(event) => {
          const offset = event.nativeEvent.contentOffset.y;
          rememberScroll(listKey, offset);
          const nowAtTop = offset <= 4;
          if (nowAtTop !== atTop) setAtTop(nowAtTop);
        }}
        onEndReached={() => void loadMore(listKey)}
        onEndReachedThreshold={2}
        extraData={[openId, focusedId, picked, withDrafts]}
        renderItem={({ item }) =>
          isSeenLine(item) ? (
            <SeenLine />
          ) : (
            <ConversationRow
              row={item}
              open={item.conversationId === openId}
              focused={showFocus && item.conversationId === focusedId}
              picked={picked?.has(item.conversationId) ?? false}
              hasDraft={withDrafts.has(item.conversationId)}
            />
          )
        }
      />
    </div>
  );
}

/** The list column: its title with search and new message, anything stopping it being live, the rows. */
export function ListPane() {
  const listKey = useAtomValue(currentListKeyAtom);
  const shownKey = useSettledListKey(listKey);
  return (
    <section
      aria-label="Conversations"
      className="flex h-full w-list shrink-0 flex-col border-r border-hairline"
      data-list-pane=""
    >
      <div className="px-2.5">
        <ListHeader />
      </div>
      <SearchChips />
      <ListBanners />
      <ListBody key={shownKey} listKey={shownKey} />
    </section>
  );
}
