/** Splits one line of a CSV or TSV file into its cells, honouring quoted cells. */
export function parseTableLine(line: string): ReadonlyArray<string> {
  const delimiter = line.includes("\t") && !line.includes(",") ? "\t" : ",";
  const cells: Array<string> = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell === "") {
      quoted = true;
    } else if (character === delimiter) {
      cells.push(cell);
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

/** Items of a list that never reorders, each with a key naming its place in the list. */
export function withPlaceKeys<T>(
  items: ReadonlyArray<T>,
  prefix: string,
): ReadonlyArray<{ readonly key: string; readonly value: T }> {
  return items.map((value, place) => ({ key: `${prefix}-${place}`, value }));
}
