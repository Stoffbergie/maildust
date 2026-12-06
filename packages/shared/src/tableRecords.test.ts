import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { declaredDelimiter, readTableRecords, type TableDelimiter } from "./tableRecords.ts";

const ROOMY = { maxRows: 1000, maxColumns: 100, maxCellLength: 1000, maxCells: 100_000 };

const cell = fc
  .array(fc.constantFrom("a", "1", " ", ",", "\t", '"', "\n", "\r\n", "é", ";"), { maxLength: 6 })
  .map((parts) => parts.join(""));

function written(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  delimiter: TableDelimiter,
  lineEnd: string,
) {
  const quotedCell = (value: string) => `"${value.replaceAll('"', '""')}"`;
  return rows.map((row) => row.map(quotedCell).join(delimiter)).join(lineEnd) + lineEnd;
}

describe("readTableRecords", () => {
  it("reads back every cell of a table written by a spreadsheet", () => {
    fc.assert(
      fc.property(
        fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom<TableDelimiter>(",", "\t"),
        fc.constantFrom("\n", "\r\n"),
        (rows, delimiter, lineEnd) => {
          const records = readTableRecords(written(rows, delimiter, lineEnd), ROOMY, delimiter);
          expect(records.rows).toEqual(rows);
          expect(records.cut).toBe(false);
        },
      ),
    );
  });

  it("splits on the delimiter a file declares, whatever its first line holds", () => {
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z,]{1,5}$/), { minLength: 2, maxLength: 4 }),
        fc.constantFrom("report.tsv", "report.TAB"),
        (cells, fileName) => {
          const declared = declaredDelimiter(fileName, "");
          const records = readTableRecords(`${cells.join("\t")}\n`, ROOMY, declared);
          expect(records.rows).toEqual([cells]);
        },
      ),
    );
  });

  it("never keeps more than its limits allow", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 400 }),
          fc
            .array(fc.array(cell, { minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 12 })
            .map((rows) => written(rows, ",", "\n")),
        ),
        fc.record({
          maxRows: fc.integer({ min: 1, max: 5 }),
          maxColumns: fc.integer({ min: 1, max: 5 }),
          maxCellLength: fc.integer({ min: 1, max: 5 }),
          maxCells: fc.integer({ min: 1, max: 10 }),
        }),
        (text, limits) => {
          const { rows } = readTableRecords(text, limits, null);
          expect(rows.length).toBeLessThanOrEqual(limits.maxRows);
          expect(rows.flat().length).toBeLessThanOrEqual(limits.maxCells);
          for (const row of rows) {
            expect(row.length).toBeLessThanOrEqual(limits.maxColumns);
            for (const value of row) expect(value.length).toBeLessThanOrEqual(limits.maxCellLength);
          }
        },
      ),
    );
  });
});
