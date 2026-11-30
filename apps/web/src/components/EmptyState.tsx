import type * as React from "react";

import { type ListKey, listSourceFromKey, locationOf } from "~/state/scopes";

import { Keys } from "./ui/kbd";

interface Copy {
  readonly title: string;
  readonly body: string;
  readonly hints: ReadonlyArray<{ readonly keys: ReadonlyArray<string>; readonly label: string }>;
}

function copyFor(listKey: ListKey, placeName: string): Copy {
  const source = listSourceFromKey(listKey);
  if (source._tag === "search") {
    return {
      title: "Nothing matches",
      body: `No conversation has “${source.query}”${source.scopeKey === null ? "" : " here"}.`,
      hints: [{ keys: ["Esc"], label: "back to the list" }],
    };
  }
  const location = locationOf(source.scopeKey);
  if (location._tag === "place" && location.place === "inbox") {
    return {
      title: "All done",
      body: `${placeName} is empty. New mail shows up here on its own.`,
      hints: [
        { keys: ["C"], label: "write" },
        { keys: ["Tab"], label: "next split" },
      ],
    };
  }
  if (location._tag === "place" && location.place === "flagged") {
    return {
      title: "Nothing flagged",
      body: "Flag a conversation to keep it here until it is done.",
      hints: [{ keys: ["S"], label: "flag a conversation" }],
    };
  }
  return {
    title: "Empty",
    body: `${placeName} has nothing in it.`,
    hints: [{ keys: ["G", "I"], label: "back to the inbox" }],
  };
}

/** A list with nothing in it: a calm, full view, set in type. */
export function EmptyState({
  listKey,
  placeName = "",
  title,
  body,
  children,
}: {
  readonly listKey?: ListKey;
  readonly placeName?: string;
  readonly title?: string;
  readonly body?: string;
  readonly children?: React.ReactNode;
}) {
  const copy = listKey === undefined ? null : copyFor(listKey, placeName);
  return (
    <div
      className="flex flex-1 flex-col items-start justify-center pb-[12vh] pl-11"
      data-list-empty=""
    >
      <h2 className="font-semibold text-[34px] text-foreground leading-[1.1] tracking-[-0.02em]">
        {title ?? copy?.title}
      </h2>
      <p className="mt-3 max-w-[46ch] text-[15px] text-muted-foreground leading-relaxed">
        {body ?? copy?.body}
      </p>
      {copy === null ? null : (
        <p className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted-foreground">
          {copy.hints.map((hint) => (
            <span key={hint.label} className="flex items-center gap-2">
              <Keys keys={hint.keys} />
              {hint.label}
            </span>
          ))}
        </p>
      )}
      {children === undefined ? null : <div className="mt-5">{children}</div>}
    </div>
  );
}
