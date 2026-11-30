import { useAtomValue } from "@effect/atom-react";
import { ArrowLeftIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { shortAccountNames } from "~/lib/accountNames";
import { isDesktop } from "~/lib/desktop";
import { SEARCH_FIELD_ID, blurActiveElement } from "~/lib/focus";
import { mailboxName } from "~/lib/mailboxOrder";
import { cn, formatCount } from "~/lib/utils";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import { splitsAtom } from "~/state/places";
import { PLACE_NAMES, locationOf } from "~/state/scopes";
import { searchChipsAtom } from "~/state/searchChips";
import { endSearch, searchAtom, setSearchInput, startSearch } from "~/state/search";
import {
  closeConversation,
  currentScopeAtom,
  moveFocusToEdge,
  readingAtom,
  selectScope,
} from "~/state/selection";

import { Kbd } from "./ui/kbd";

function usePlaceTitle() {
  const scopeKey = useAtomValue(currentScopeAtom);
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const location = locationOf(scopeKey);
  if (location._tag === "place") return { title: PLACE_NAMES[location.place], detail: null };
  const mailbox = allMailboxes.find((candidate) => candidate.id === location.mailboxId);
  if (mailbox === undefined) return { title: "", detail: null };
  const names = shortAccountNames(everyAccount);
  return { title: mailboxName(mailbox), detail: names.get(mailbox.accountId) ?? null };
}

function SplitTabs() {
  const splits = useAtomValue(splitsAtom);
  const current = useAtomValue(currentScopeAtom);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tabs = strip.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [];
    const selected = [...tabs].find((tab) => tab.dataset.scope === current);
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  if (splits.length < 2) return null;
  return (
    <div
      ref={strip}
      role="tablist"
      aria-label="Splits"
      className="app-no-drag no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] pr-6"
    >
      {splits.map((split) => {
        const selected = split.scopeKey === current;
        return (
          <button
            key={split.scopeKey}
            type="button"
            role="tab"
            aria-selected={selected}
            data-split={split.accountId ?? "all"}
            data-scope={split.scopeKey}
            onClick={() => selectScope(split.scopeKey)}
            className={cn(
              "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              selected
                ? "bg-key font-medium text-foreground"
                : "text-muted-foreground hover:bg-hover hover:text-foreground",
            )}
          >
            <span className="max-w-40 truncate">{split.label}</span>
            {split.unread > 0 ? (
              <span className="text-[12px] text-muted-foreground tabular-nums">
                {formatCount(split.unread)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function SearchInput() {
  const search = useAtomValue(searchAtom);
  return (
    <div className="app-no-drag relative w-[min(36%,300px)] shrink-0">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        id={SEARCH_FIELD_ID}
        type="search"
        autoComplete="off"
        spellCheck={false}
        placeholder="Search"
        aria-label="Search mail"
        value={search.input}
        onFocus={startSearch}
        onBlur={() => {
          if (search.input.trim() === "") endSearch();
        }}
        onChange={(event) => setSearchInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            endSearch();
            blurActiveElement();
            return;
          }
          if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            blurActiveElement();
            moveFocusToEdge("first");
          }
        }}
        className="peer h-8 w-full select-text rounded-lg border border-transparent bg-key pr-8 pl-8 text-[13.5px] outline-none placeholder:text-muted-foreground focus:border-ring/50 focus:bg-surface [&::-webkit-search-cancel-button]:hidden"
      />
      {search.input === "" ? (
        <Kbd className="absolute top-1/2 right-2 -translate-y-1/2 peer-focus:invisible">/</Kbd>
      ) : (
        <button
          type="button"
          aria-label="Clear search"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            endSearch();
            blurActiveElement();
          }}
          className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** One-key narrowing above search results: 1 to 9 apply or remove a chip; they stack. */
export function SearchChips() {
  const chips = useAtomValue(searchChipsAtom);
  return (
    <div
      className="no-scrollbar mx-auto flex h-10 w-full max-w-[1040px] shrink-0 items-center gap-1.5 overflow-x-auto px-9"
      role="group"
      aria-label="Narrow the search"
      data-search-chips=""
    >
      {chips.map((chip, index) => (
        <button
          key={chip.id}
          type="button"
          aria-pressed={chip.active}
          onPointerDown={(event) => event.preventDefault()}
          onClick={chip.toggle}
          className={cn(
            "flex h-7 items-center gap-2 rounded-full border pr-3 pl-1.5 text-[13px] outline-none",
            chip.active
              ? "border-transparent bg-accent text-accent-foreground"
              : "border-hairline text-foreground hover:bg-hover",
          )}
        >
          <Kbd
            className={cn(
              "rounded-full",
              chip.active && "border-transparent bg-accent-foreground/20 text-accent-foreground",
            )}
          >
            {index + 1}
          </Kbd>
          <span className="max-w-48 truncate">{chip.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The window's title row: the place and its splits, or the way back while reading. */
export function TopBar() {
  const reading = useAtomValue(readingAtom);
  const { title, detail } = usePlaceTitle();
  return (
    <header
      className={cn(
        "app-drag flex h-[var(--titlebar-height)] shrink-0 items-center",
        isDesktop() ? "pl-[84px]" : "pl-0",
      )}
    >
      <div className="mx-auto flex w-full min-w-0 max-w-[1040px] items-center gap-4 px-6">
        {reading === null ? (
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <h1 className="shrink-0 pl-3 font-semibold text-[15px] tracking-[-0.01em]">
              {title}
              {detail === null ? null : (
                <span className="ml-2 font-normal text-muted-foreground">{detail}</span>
              )}
            </h1>
            <SplitTabs />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              onClick={closeConversation}
              className="app-no-drag flex h-8 items-center gap-2 rounded-lg pr-2.5 pl-2 text-[13.5px] text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              data-back=""
            >
              <ArrowLeftIcon className="size-4" />
              <span>{title}</span>
              <Kbd>Esc</Kbd>
            </button>
          </div>
        )}
        <SearchInput />
      </div>
    </header>
  );
}
