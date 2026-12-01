import { ATTACHMENT_TEXT_LIMIT_BYTES, type TextFormat } from "@mailbridge/contracts";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { parseTableLine, withPlaceKeys } from "./tableText";

const MAX_TABLE_ROWS = 2_000;

type TextState =
  | { readonly _tag: "loading" }
  | { readonly _tag: "failed" }
  | { readonly _tag: "ready"; readonly text: string };

function lineCount(text: string): number {
  if (text === "") return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.split("\n").length;
}

function countPhrase(count: number, unit: "line" | "row"): string {
  return `${count.toLocaleString()} ${unit}${count === 1 ? "" : "s"}`;
}

function Table({ text }: { readonly text: string }) {
  const lines = text.split("\n").filter((line) => line !== "");
  const [header, ...rows] = lines.slice(0, MAX_TABLE_ROWS + 1).map(parseTableLine);
  const columns = Math.max(header?.length ?? 0, ...rows.map((row) => row.length));
  const cells = (row: ReadonlyArray<string>) =>
    Array.from({ length: columns }, (_, index) => row[index] ?? "");
  return (
    <table className="min-w-full border-separate border-spacing-0 text-code tabular text-fg-body">
      {header === undefined ? null : (
        <thead>
          <tr>
            {withPlaceKeys(cells(header), "heading").map((cell) => (
              <th
                key={cell.key}
                className="sticky top-0 border-b border-hairline-strong bg-ground px-3 py-2 text-left font-medium whitespace-nowrap text-fg"
              >
                {cell.value}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {withPlaceKeys(rows, "row").map((row) => (
          <tr key={row.key}>
            {withPlaceKeys(cells(row.value), row.key).map((cell) => (
              <td key={cell.key} className="border-b border-hairline px-3 py-1.5 whitespace-nowrap">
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
 * type, and CSV as a table. Only text arrives here; markup is shown as its source, never run.
 */
export function PreviewText({
  url,
  format,
  originalSize,
  onDetail,
  onFailed,
}: {
  readonly url: string;
  readonly format: TextFormat;
  readonly originalSize: number;
  readonly onDetail: (detail: string) => void;
  readonly onFailed: () => void;
}) {
  const [state, setState] = useState<TextState>({ _tag: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok || response.status === 204) throw new Error("No text");
        return response.text();
      })
      .then((text) => setState({ _tag: "ready", text }))
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ _tag: "failed" });
        onFailed();
      });
    return () => controller.abort();
  }, [url, onFailed]);

  const text = state._tag === "ready" ? state.text : null;
  useEffect(() => {
    if (text === null) return;
    const count = lineCount(text);
    onDetail(
      format === "table" ? countPhrase(Math.max(0, count - 1), "row") : countPhrase(count, "line"),
    );
  }, [text, format, onDetail]);

  const isCut = originalSize > ATTACHMENT_TEXT_LIMIT_BYTES;
  return (
    <div
      tabIndex={-1}
      className="size-full overflow-auto bg-ground outline-none"
      data-preview-content="text"
    >
      {text === null ? null : (
        <div
          className={cn("select-text px-reader py-8", format === "prose" && "mx-auto max-w-[76ch]")}
        >
          {format === "table" ? (
            <Table text={text} />
          ) : (
            <pre
              className={cn(
                "break-words whitespace-pre-wrap text-fg-body",
                format === "code" ? "font-mono text-code" : "font-sans text-body",
              )}
            >
              {text}
            </pre>
          )}
          {isCut ? (
            <p className="pt-6 text-label text-secondary">
              The rest of this file is in the original.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
