import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { ConversationSummary, ScheduledSend } from "@maildust/contracts";
import { inboxSortTime } from "@maildust/shared/threadStatus";
import { SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { SEARCH_FIELD_ID, blurActiveElement } from "~/lib/focus";
import { registerListReveal } from "~/lib/listReveal";
import { mailboxName } from "~/lib/mailboxOrder";
import { longWakeTime } from "~/lib/snoozeWords";
import { cn } from "~/lib/utils";
import { useCheckingForMail } from "~/state/checkMail";
import { type ComposeDraft, openDraftIdAtom, startNewMessage } from "~/state/compose";
import {
  conversationsWithDraftsAtom,
  draftsForSource,
  unsentDraftsAtom,
} from "~/state/draftMarkers";
import { loadMore, refreshList, visibleListFamily } from "~/state/lists";
import { rememberScroll, rememberedScroll } from "~/state/placeMemory";
import { useSeenLine } from "~/state/seenLine";
import { visibleMailboxesAtom } from "~/state/mail";
import {
  type InboxFilter,
  filterInboxRows,
  inboxFilterAtom,
  setInboxFilter,
} from "~/state/inboxFilter";
import { isInboxSource, pinnedCount } from "~/state/inboxOrder";
import { accountNamesAtom, triageCountsAtom } from "~/state/places";
import { scheduledForSource, scheduledSendsAtom } from "~/state/scheduledSends";
import { type ListKey, PLACE_NAMES, listSourceFromKey, locationOf } from "~/state/scopes";
import { searchAtom, setSearchInput, startSearch } from "~/state/search";
import { searchChipsAtom } from "~/state/searchChips";
import {
  currentListKeyAtom,
  currentScopeAtom,
  finishSearch,
  leaveSearch,
  openConversationAtom,
  pendingOpenAtom,
  resolvedSelectionAtom,
} from "~/state/selection";
import { sidebarCollapsedAtom } from "~/state/ui";

import { WindowBar } from "../sidebar/WindowBar";
import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { ConversationRow, ROW_SLOT_HEIGHT } from "./ConversationRow";
import { DraftRow } from "./DraftRow";
import { ListBanners } from "./ListBanners";
import { CLOSED_ROW_MENU, RowMenu } from "./RowMenu";
import { ScheduledRow } from "./ScheduledRow";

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

function SearchField({ collapsed }: { readonly collapsed: boolean }) {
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
      className={cn(
        "app-no-drag h-7 min-w-0 flex-1 select-text bg-transparent text-title text-fg outline-none placeholder:text-secondary [&::-webkit-search-cancel-button]:hidden",
        collapsed && "pl-2",
      )}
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
        <SearchField collapsed={collapsed} />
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
      <IconButton label="New message" size="header" primary onClick={() => startNewMessage()}>
        <SquarePenIcon {...ICON} />
      </IconButton>
    </header>
  );
}

const INBOX_FILTERS: ReadonlyArray<{ readonly id: InboxFilter; readonly label: string }> = [
  { id: "all", label: "All" },
  { id: "people", label: "People" },
  { id: "automated", label: "Automated" },
];

/** Quiet inbox filter between all mail, people, and automated/newsletters. */
function InboxFilterBar({ listKey }: { readonly listKey: ListKey }) {
  const searching = useAtomValue(searchAtom).active;
  const active = useAtomValue(inboxFilterAtom);
  if (searching || !isInboxSource(listSourceFromKey(listKey))) return null;
  return (
    <div
      className="flex shrink-0 items-center gap-1.5 px-6 pt-1 pb-2"
      role="group"
      aria-label="Filter inbox"
      data-inbox-filters=""
    >
      {INBOX_FILTERS.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={active === option.id}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => setInboxFilter(option.id)}
          className={cn(
            "flex h-chip shrink-0 items-center rounded-full px-3 text-ui transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) active:[scale:var(--motion-press-scale)]",
            active === option.id
              ? "bg-popover-chosen text-fg ring-1 ring-inset ring-pill-border"
              : "bg-soft text-fg-read hover:text-fg",
          )}
          data-inbox-filter={option.id}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Narrowing for search results, applied and removed by click or by the 1 to 9 keys. */
function SearchChips() {
  const chips = useAtomValue(searchChipsAtom);
  const stripRef = useRef<HTMLDivElement>(null);
  const prevActive = useRef<ReadonlySet<string>>(new Set());
  const hasChips = chips.length > 0;

  useEffect(() => {
    const activeIds = new Set(chips.filter((chip) => chip.active).map((chip) => chip.id));
    const newlyActive = [...activeIds].find((id) => !prevActive.current.has(id));
    prevActive.current = activeIds;
    if (newlyActive === undefined) return;
    stripRef.current
      ?.querySelector<HTMLElement>(`[data-search-chip="${CSS.escape(newlyActive)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chips]);

  useEffect(() => {
    if (!hasChips) return;
    const el = stripRef.current;
    if (el === null) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasChips]);

  if (!hasChips) return null;
  return (
    <div
      ref={stripRef}
      className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain px-6 pt-1 pb-2"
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
            "flex h-chip shrink-0 items-center rounded-full px-3 text-ui transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) active:[scale:var(--motion-press-scale)]",
            chip.active
              ? "bg-popover-chosen text-fg ring-1 ring-inset ring-pill-border"
              : "bg-soft text-fg-read hover:text-fg",
          )}
          data-search-chip={chip.id}
        >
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
      className="flex flex-col opacity-100 transition-opacity delay-300 duration-150 ease-(--ease-out-quick) starting:opacity-0"
      aria-hidden="true"
      data-list-loading=""
    >
      {[62, 48, 70, 54, 66, 44].map((width) => (
        <div key={width} className="mx-2.5 flex h-row-slot items-center gap-2.5 px-3.5 pb-0.5">
          <span className="size-7 shrink-0 rounded-full bg-soft" />
          <span className="flex flex-1 flex-col gap-2">
            <span className="h-2.5 w-28 rounded bg-soft" />
            <span className="h-2.5 rounded bg-faint" style={{ width: `${width}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

const SEEN_LINE = { kind: "seenLine" } as const;
const SEEN_LINE_HEIGHT = 32;
const DRAFT_GROUP_LINE = { kind: "groupLine", id: "draft-group-line" } as const;
const FLAG_GROUP_LINE = { kind: "groupLine", id: "flag-group-line" } as const;
const GROUP_LINE_HEIGHT = 12;

interface DraftItem {
  readonly kind: "draft";
  readonly draft: ComposeDraft;
}

interface ScheduledItem {
  readonly kind: "scheduled";
  readonly item: ScheduledSend;
}

type ListItem =
  | ConversationSummary
  | DraftItem
  | ScheduledItem
  | typeof SEEN_LINE
  | typeof DRAFT_GROUP_LINE
  | typeof FLAG_GROUP_LINE;

function isSeenLine(item: ListItem): item is typeof SEEN_LINE {
  return item === SEEN_LINE;
}

function isGroupLine(item: ListItem): item is typeof DRAFT_GROUP_LINE | typeof FLAG_GROUP_LINE {
  return item === DRAFT_GROUP_LINE || item === FLAG_GROUP_LINE;
}

function isDraftItem(item: ListItem): item is DraftItem {
  return "kind" in item && item.kind === "draft";
}

function isScheduledItem(item: ListItem): item is ScheduledItem {
  return "kind" in item && item.kind === "scheduled";
}

function isRow(item: ListItem): item is ConversationSummary {
  return !isSeenLine(item) && !isGroupLine(item) && !isDraftItem(item) && !isScheduledItem(item);
}

function keyOf(item: ListItem): string {
  if (isSeenLine(item)) return "seen-line";
  if (isGroupLine(item)) return item.id;
  if (isDraftItem(item)) return `draft:${item.draft.id}`;
  if (isScheduledItem(item)) return `scheduled:${item.item.id}`;
  return item.conversationId;
}

function typeOf(item: ListItem): string {
  if (isSeenLine(item)) return "seen-line";
  if (isGroupLine(item)) return "group-line";
  if (isDraftItem(item)) return "draft";
  if (isScheduledItem(item)) return "scheduled";
  return "row";
}

function heightOf(item: ListItem): number {
  if (isSeenLine(item)) return SEEN_LINE_HEIGHT;
  if (isGroupLine(item)) return GROUP_LINE_HEIGHT;
  return ROW_SLOT_HEIGHT;
}

/** The hairline separating top pinned groups (drafts, flagged) from what follows. */
function GroupLine() {
  return (
    <div className="flex h-3 items-center px-3.5" aria-hidden="true" data-group-line="">
      <span className="h-px flex-1 bg-hairline-strong" />
    </div>
  );
}

/**
 * The list's rows with its lines: unsent drafts first (above flagged), a hairline after them,
 * flagged conversations next, a hairline after them, and the seen line before the first ordinary
 * row the user had already seen.
 */
function listItems(
  drafts: ReadonlyArray<ComposeDraft>,
  scheduled: ReadonlyArray<ScheduledSend>,
  rows: ReadonlyArray<ConversationSummary>,
  pinned: number,
  seenAt: number | null,
): ReadonlyArray<ListItem> {
  const leadingItems: ReadonlyArray<ListItem> = [
    ...drafts.map((draft): DraftItem => ({ kind: "draft", draft })),
    ...scheduled.map((item): ScheduledItem => ({ kind: "scheduled", item })),
  ];
  const top = rows.slice(0, pinned);
  const rest = rows.slice(pinned);
  const lineIndex = seenLineIndex(rest, seenAt);
  const restItems: ReadonlyArray<ListItem> =
    lineIndex === -1 ? rest : [...rest.slice(0, lineIndex), SEEN_LINE, ...rest.slice(lineIndex)];
  const rowItems: ReadonlyArray<ListItem> =
    top.length === 0 || rest.length === 0
      ? [...top, ...restItems]
      : [...top, FLAG_GROUP_LINE, ...restItems];
  if (leadingItems.length === 0) return rowItems;
  if (rowItems.length === 0) return leadingItems;
  return [...leadingItems, DRAFT_GROUP_LINE, ...rowItems];
}

/**
 * The inbox when nothing needs the owner: one line, and when anything is snoozed, its next return.
 * Mail is still asked quietly in the background while the window is in front.
 */
function InboxZero() {
  const nextWakeAt = useAtomValue(triageCountsAtom).nextWakeAt;
  useCheckingForMail();
  return (
    <div className="flex flex-col px-6 pt-3" data-inbox-zero="">
      <p className="text-ui font-semibold text-fg">Nothing needs you</p>
      {nextWakeAt === null ? null : (
        <p className="tabular text-meta text-secondary">
          Next back {longWakeTime(new Date(nextWakeAt))}
        </p>
      )}
    </div>
  );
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
  const index = rows.findIndex((row) => inboxSortTime(row) <= seenAt);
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
  const pendingOpen = useAtomValue(pendingOpenAtom);
  const highlightedId =
    pendingOpen !== null && pendingOpen.listKey === listKey ? pendingOpen.conversationId : openId;
  const withDrafts = useAtomValue(conversationsWithDraftsAtom);
  const allUnsentDrafts = useAtomValue(unsentDraftsAtom);
  const allScheduled = useAtomValue(scheduledSendsAtom);
  const openDraftId = useAtomValue(openDraftIdAtom);
  const inboxFilter = useAtomValue(inboxFilterAtom);
  const seenAt = useSeenLine(listKey);
  const source = listSourceFromKey(listKey);
  const visibleRows = filterInboxRows(list.rows, source, inboxFilter);
  const hideLeading = isInboxSource(source) && inboxFilter === "automated";
  const leadingDrafts = hideLeading ? [] : draftsForSource(allUnsentDrafts, source);
  const leadingScheduled = hideLeading ? [] : scheduledForSource(allScheduled, source);
  const pinned = isInboxSource(source) ? pinnedCount(visibleRows) : 0;
  const items = listItems(leadingDrafts, leadingScheduled, visibleRows, pinned, seenAt);
  const legendRef = useRef<LegendListRef | null>(null);
  const revealDataRef = useRef({ rows: visibleRows, items });
  useLayoutEffect(() => {
    revealDataRef.current = { rows: visibleRows, items };
  });
  useEffect(() => {
    registerListReveal((index) => {
      const legend = legendRef.current;
      if (legend === null) return;
      const { rows: currentRows, items: currentItems } = revealDataRef.current;
      const row = currentRows[index];
      const itemIndex =
        row === undefined
          ? index
          : currentItems.findIndex(
              (item) => isRow(item) && item.conversationId === row.conversationId,
            );
      void legend.scrollIndexIntoView({
        index: itemIndex === -1 ? index : itemIndex,
        animated: false,
        viewportMargin: { start: ROW_SLOT_HEIGHT, end: ROW_SLOT_HEIGHT },
      });
    });
    return () => registerListReveal(null);
  }, [legendRef, revealDataRef]);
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
  const [rowMenu, setRowMenu] = useState(CLOSED_ROW_MENU);
  const menuIds = new Set(
    rowMenu.open && rowMenu.kind === "rows" ? rowMenu.rows.map((row) => row.conversationId) : [],
  );
  const menuDraftId = rowMenu.open && rowMenu.kind === "draft" ? rowMenu.draft.id : null;
  const menuScheduledId = rowMenu.open && rowMenu.kind === "scheduled" ? rowMenu.item.id : null;

  if (visibleRows.length === 0 && leadingDrafts.length === 0 && leadingScheduled.length === 0) {
    if (list.status === "loading") return <SkeletonRows />;
    if (list.status === "failed") {
      return (
        <ListMessage>
          <p>Couldn't load this list.</p>
          <Button onClick={() => void refreshList(listKey)}>Try again</Button>
        </ListMessage>
      );
    }
    if (source._tag === "search") {
      return (
        <ListMessage>
          <p className="wrap-anywhere">No conversation has “{source.query}”.</p>
        </ListMessage>
      );
    }
    if (isInboxSource(source) && inboxFilter !== "all" && list.rows.length > 0) {
      return (
        <ListMessage>
          <p>
            {inboxFilter === "people"
              ? "No conversations from people right now."
              : "No automated mail right now."}
          </p>
        </ListMessage>
      );
    }
    if (isInboxSource(source)) return <InboxZero />;
    return null;
  }

  const listbox = (
    <div
      className="relative min-h-0 flex-1"
      role="listbox"
      aria-multiselectable="true"
      aria-label="Conversations"
      data-list-key={listKey}
    >
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-hairline transition-opacity duration-150",
          atTop ? "opacity-0" : "opacity-100",
        )}
      />
      <LegendList<ListItem>
        ref={legendRef}
        className="no-scrollbar h-full overscroll-contain px-2.5"
        contentContainerStyle={{ paddingBottom: 16 }}
        data={items}
        initialScrollOffset={initialOffset}
        keyExtractor={keyOf}
        getItemType={typeOf}
        getFixedItemSize={heightOf}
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
        extraData={[highlightedId, focusedId, picked, withDrafts, openDraftId, rowMenu]}
        renderItem={({ item }) => {
          if (isSeenLine(item)) return <SeenLine />;
          if (isGroupLine(item)) return <GroupLine />;
          if (isDraftItem(item)) {
            return (
              <DraftRow
                draft={item.draft}
                active={item.draft.id === openDraftId}
                menuTarget={item.draft.id === menuDraftId}
              />
            );
          }
          if (isScheduledItem(item)) {
            return <ScheduledRow item={item.item} menuTarget={item.item.id === menuScheduledId} />;
          }
          return (
            <ConversationRow
              row={item}
              open={item.conversationId === highlightedId}
              focused={showFocus && item.conversationId === focusedId}
              picked={picked?.has(item.conversationId) ?? false}
              hasDraft={withDrafts.has(item.conversationId)}
              menuTarget={menuIds.has(item.conversationId)}
            />
          );
        }}
      />
    </div>
  );

  return (
    <RowMenu
      listRows={visibleRows}
      drafts={leadingDrafts}
      scheduled={leadingScheduled}
      picked={picked}
      target={rowMenu}
      onTargetChange={setRowMenu}
    >
      {listbox}
    </RowMenu>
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
      <InboxFilterBar listKey={shownKey} />
      <SearchChips />
      <ListBanners />
      <ListBody key={shownKey} listKey={shownKey} />
    </section>
  );
}
