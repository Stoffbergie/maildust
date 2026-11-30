import { useAtomValue } from "@effect/atom-react";

import { cn } from "~/lib/utils";
import { searchAtom, setSearchEverywhere } from "~/state/search";

export function SearchScopeBar({ scopeTitle }: { readonly scopeTitle: string }) {
  const search = useAtomValue(searchAtom);
  if (!search.active || search.input.trim() === "") return null;
  const options = [
    { value: true, label: "All mailboxes" },
    { value: false, label: scopeTitle === "" ? "This mailbox" : scopeTitle },
  ];
  return (
    <div className="flex shrink-0 items-center gap-2 px-4 pb-2" data-search-scope="">
      <span className="text-2xs text-muted-foreground">Search in</span>
      <div
        className="flex rounded-md bg-foreground/[0.05] p-0.5"
        role="radiogroup"
        aria-label="Search in"
      >
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={search.everywhere === option.value}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setSearchEverywhere(option.value)}
            className={cn(
              "h-5 max-w-40 truncate rounded px-2 text-2xs",
              search.everywhere === option.value
                ? "bg-background font-medium text-foreground shadow-xs dark:bg-white/[0.1]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
