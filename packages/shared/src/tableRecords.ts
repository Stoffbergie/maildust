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

export type TableDelimiter = "," | "\t";

const DELIMITERS_BY_EXTENSION: Readonly<Record<string, TableDelimiter>> = {
  tsv: "\t",
  tab: "\t",
  csv: ",",
};
const DELIMITERS_BY_TYPE: Readonly<Record<string, TableDelimiter>> = {
  "text/tab-separated-values": "\t",
  "text/csv": ",",
  "application/csv": ",",
  "text/comma-separated-values": ",",
};

/**
 * The delimiter a file declares by its name or type: a tab for `.tsv` or
 * `text/tab-separated-values`, a comma for `.csv` or `text/csv`. Null when neither says, or when
 * the name and the type disagree.
 */
export function declaredDelimiter(fileName: string, mimeType: string): TableDelimiter | null {
  const { byName, byType } = tableDeclarations(fileName, mimeType);
  if (byName !== undefined && byType !== undefined && byName !== byType) return null;
  return byName ?? byType ?? null;
}

/** Whether the file's name or its type says it is a table, CSV or TSV. */
export function declaresTable(fileName: string, mimeType: string): boolean {
  const { byName, byType } = tableDeclarations(fileName, mimeType);
  return byName !== undefined || byType !== undefined;
}

function tableDeclarations(fileName: string, mimeType: string) {
  const dot = fileName.lastIndexOf(".");
  const extension = dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
  const type = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return { byName: DELIMITERS_BY_EXTENSION[extension], byType: DELIMITERS_BY_TYPE[type] };
}

/** A guess for a file that declares nothing: tabs in its first line and no commas mean TSV. */
function guessedDelimiter(text: string): TableDelimiter {
  const firstLineEnd = text.indexOf("\n");
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  return firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
}

/**
 * Reads CSV or TSV into records, split on the declared delimiter or, when the file declares none,
 * a guessed one, the way spreadsheets do: a quoted cell may hold the delimiter,
 * doubled quotes and line breaks. Reading is bounded before anything is kept, so one enormous
 * record or a file of countless rows costs no more than the limits allow.
 */
export function readTableRecords(
  text: string,
  limits: TableLimits,
  declared: TableDelimiter | null,
): TableRecords {
  const delimiter = declared ?? guessedDelimiter(text);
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
