import { useAtomValue } from "@effect/atom-react";
import { SearchIcon, XIcon } from "lucide-react";

import { MOD } from "~/commands";
import { SEARCH_FIELD_ID, blurActiveElement } from "~/lib/focus";
import { endSearch, searchAtom, setSearchInput, startSearch } from "~/state/search";
import { moveFocusToEdge } from "~/state/selection";
import { setFocusRegion } from "~/state/ui";

import { Kbd } from "./ui/kbd";

export function SearchField() {
  const search = useAtomValue(searchAtom);
  return (
    <div className="app-no-drag relative w-[min(46%,15rem)] shrink-0">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        id={SEARCH_FIELD_ID}
        type="search"
        autoComplete="off"
        spellCheck={false}
        placeholder="Search"
        aria-label="Search mail"
        value={search.input}
        onFocus={() => {
          startSearch();
          setFocusRegion("list");
        }}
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
            setFocusRegion("list");
            moveFocusToEdge("first");
          }
        }}
        className="peer h-7 w-full select-text rounded-md border border-transparent bg-foreground/[0.055] pr-7 pl-7 text-[13px] outline-none placeholder:text-muted-foreground focus:border-ring/60 focus:bg-background focus:ring-2 focus:ring-ring/20 [&::-webkit-search-cancel-button]:hidden"
      />
      {search.input === "" ? (
        <Kbd className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 peer-focus:hidden">
          {MOD}F
        </Kbd>
      ) : (
        <button
          type="button"
          aria-label="Clear search"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            endSearch();
            blurActiveElement();
          }}
          className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded-full bg-foreground/25 text-background hover:bg-foreground/40"
        >
          <XIcon className="size-2.5" strokeWidth={3} />
        </button>
      )}
    </div>
  );
}
