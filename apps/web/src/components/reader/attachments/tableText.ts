import { readTableRecords, type TableDelimiter } from "@mailbridge/shared/tableRecords";

/**
 * How much of a table the preview reads and draws. Cells are counted as drawn, padding included,
 * so one enormous row cannot make every other row as wide as itself.
 */
const TABLE_LIMITS = { maxRows: 2_001, maxColumns: 40, maxCellLength: 400, maxCells: 30_000 };
const MAX_DRAWN_CELLS = 30_000;

export interface PreviewTable {
  readonly header: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly columns: number;
  /** True when rows, columns or characters were left out. */
  readonly cut: boolean;
}

/** A CSV or TSV read quote-aware and fitted into the drawn-cell budget, keeping whole rows. */
export function previewTable(text: string, delimiter: TableDelimiter | null): PreviewTable {
  const records = readTableRecords(text, TABLE_LIMITS, delimiter);
  const columns = Math.max(1, records.columns);
  const [header = [], ...body] = records.rows;
  const rowBudget = Math.max(0, Math.floor(MAX_DRAWN_CELLS / columns) - 1);
  const rows = body.slice(0, rowBudget);
  return { header, rows, columns, cut: records.cut || rows.length < body.length };
}

/** Items of a list that never reorders, each with a key naming its place in the list. */
export function withPlaceKeys<T>(
  items: ReadonlyArray<T>,
  prefix: string,
): ReadonlyArray<{ readonly key: string; readonly value: T }> {
  return items.map((value, place) => ({ key: `${prefix}-${place}`, value }));
}
