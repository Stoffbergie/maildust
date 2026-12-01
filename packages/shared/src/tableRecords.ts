export interface TableLimits {
  /** Records past this many are not read. */
  readonly maxRows: number;
  /** Cells past this many in a record are dropped. */
  readonly maxColumns: number;
  /** Characters past this many in a cell are dropped. */
  readonly maxCellLength: number;
  /** Reading stops once this many cells have been kept in all. */
  readonly maxCells: number;
}

export interface TableRecords {
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  /** The widest record kept, in cells. */
  readonly columns: number;
  /** True when rows, columns, cells or characters were left out to stay within the limits. */
  readonly cut: boolean;
}

/** A tab-separated file has tabs in its first line and no commas; anything else is CSV. */
export function tableDelimiter(text: string): "," | "\t" {
  const firstLineEnd = text.indexOf("\n");
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  return firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
}

/**
 * Reads CSV or TSV into records the way spreadsheets do: a quoted cell may hold the delimiter,
 * doubled quotes and line breaks. Reading is bounded before anything is kept, so one enormous
 * record or a file of countless rows costs no more than the limits allow.
 */
export function readTableRecords(text: string, limits: TableLimits): TableRecords {
  const delimiter = tableDelimiter(text);
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let cell = "";
  let quoted = false;
  let cut = false;
  let cells = 0;
  let columns = 0;

  const endCell = () => {
    if (row.length < limits.maxColumns && cells < limits.maxCells) {
      row.push(cell);
      cells += 1;
    } else {
      cut = true;
    }
    cell = "";
  };
  const endRow = () => {
    endCell();
    columns = Math.max(columns, row.length);
    rows.push(row);
    row = [];
  };
  const addCharacter = (character: string) => {
    if (cell.length < limits.maxCellLength) cell += character;
    else cut = true;
  };

  for (let index = 0; index < text.length; index += 1) {
    if (rows.length >= limits.maxRows || cells >= limits.maxCells) {
      cut = true;
      return { rows, columns, cut };
    }
    const character = text[index] ?? "";
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        addCharacter('"');
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        addCharacter(character);
      }
      continue;
    }
    if (character === '"' && cell === "") {
      quoted = true;
    } else if (character === delimiter) {
      endCell();
    } else if (character === "\n") {
      endRow();
    } else if (character === "\r") {
      if (text[index + 1] !== "\n") endRow();
    } else {
      addCharacter(character);
    }
  }
  if (cell !== "" || row.length > 0) endRow();
  return { rows, columns, cut };
}
