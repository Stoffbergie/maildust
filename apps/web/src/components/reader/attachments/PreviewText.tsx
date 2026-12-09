import { ATTACHMENT_CUT_HEADER, type TextFormat } from "@maildust/contracts";
import type { TableDelimiter } from "@maildust/shared/tableRecords";
import { useEffect, useMemo, useState } from "react";

import { cn, pluralize } from "~/lib/utils";

import { type PreviewTable, previewTable, withPlaceKeys } from "./tableText";

type TextState =
  | { readonly _tag: "loading" }
  | { readonly _tag: "failed" }
  | { readonly _tag: "ready"; readonly text: string; readonly cut: boolean };

function lineCount(text: string): number {
  if (text === "") return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.split("\n").length;
}

function countPhrase(count: number, unit: "line" | "row", more: boolean): string {
  const amount = `${count.toLocaleString()}${more ? "+" : ""}`;
  return `${amount} ${unit}${count === 1 && !more ? "" : "s"}`;
}

function Table({ table }: { readonly table: PreviewTable }) {
  const padded = (row: ReadonlyArray<string>) =>
    Array.from({ length: table.columns }, (_, index) => row[index] ?? "");
  return (
    <table className="min-w-full border-separate border-spacing-0 text-code tabular text-fg-body">
      <thead>
        <tr>
          {withPlaceKeys(padded(table.header), "heading").map((cell) => (
            <th
              key={cell.key}
              className="sticky top-0 border-b border-hairline-strong bg-ground px-3 py-2 text-left font-medium whitespace-nowrap text-fg"
            >
              {cell.value}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {withPlaceKeys(table.rows, "row").map((row) => (
          <tr key={row.key}>
            {withPlaceKeys(padded(row.value), row.key).map((cell) => (
              <td
                key={cell.key}
                className="border-b border-hairline px-3 py-1.5 whitespace-pre-line"
              >
                {cell.value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * A text file as text: prose wrapped at a reading width, code and logs wrapped in fixed-width
 * type with tabs drawn four wide, and CSV or TSV as a table read quote-aware and within limits.
 * Only text arrives here; markup is shown as its source, never run. When the file or the table
 * was cut, it says so at the end.
 */
export function PreviewText({
  url,
  format,
  delimiter,
  onDetail,
  onFailed,
}: {
  readonly url: string;
  readonly format: TextFormat;
  /** The delimiter the file declares by its name or type, for a table. */
  readonly delimiter: TableDelimiter | null;
  readonly onDetail: (detail: string) => void;
  readonly onFailed: () => void;
}) {
  const [state, setState] = useState<TextState>({ _tag: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok || response.status === 204) throw new Error("No text");
        const cut = response.headers.get(ATTACHMENT_CUT_HEADER) === "1";
        return { text: await response.text(), cut };
      })
      .then(({ text, cut }) => setState({ _tag: "ready", text, cut }))
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ _tag: "failed" });
        onFailed();
      });
    return () => controller.abort();
  }, [url, onFailed]);

  const text = state._tag === "ready" ? state.text : null;
  const textCut = state._tag === "ready" && state.cut;
  const table = useMemo(
    () => (text !== null && format === "table" ? previewTable(text, delimiter) : null),
    [text, format, delimiter],
  );
  useEffect(() => {
    if (text === null) return;
    if (table !== null) onDetail(countPhrase(table.rows.length, "row", table.cut || textCut));
    else onDetail(countPhrase(lineCount(text), "line", textCut));
  }, [text, table, textCut, onDetail]);

  const isCut = textCut || (table?.cut ?? false);
  return (
    <div
      tabIndex={-1}
      className="size-full overflow-auto overscroll-contain bg-ground outline-none"
      data-preview-content="text"
    >
      {text === null ? null : (
        <div
          className={cn("select-text px-reader py-8", format === "prose" && "mx-auto max-w-[76ch]")}
        >
          {table !== null ? (
            <Table table={table} />
          ) : (
            <pre
              className={cn(
                "break-words whitespace-pre-wrap text-fg-body [tab-size:4]",
                format === "code" ? "font-mono text-code" : "font-sans text-body",
              )}
            >
              {text}
            </pre>
          )}
          {isCut ? (
            <p className="pt-6 text-label text-secondary" data-preview-cut="">
              {table !== null
                ? `Showing the first ${pluralize(table.rows.length, "row")} and ${pluralize(table.columns, "column")}. The rest is in the original.`
                : "The rest of this file is in the original."}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
