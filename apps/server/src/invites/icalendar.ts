/** One content line of an iCalendar file: `NAME;PARAM=value:VALUE`, with its value unparsed. */
export interface ContentLine {
  readonly name: string;
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
}

/** A `BEGIN:`…`END:` block with its own lines and the blocks inside it. */
export interface CalendarComponent {
  readonly name: string;
  readonly lines: ReadonlyArray<ContentLine>;
  readonly children: ReadonlyArray<CalendarComponent>;
}

/** Deeper than any real calendar nests; a block below this is read as part of its parent. */
const MAX_DEPTH = 8;

interface OpenComponent {
  readonly name: string;
  readonly lines: Array<ContentLine>;
  readonly children: Array<CalendarComponent>;
}

/** Joins lines folded onto the next with a leading space or tab, as RFC 5545 folds them. */
function unfold(text: string): ReadonlyArray<string> {
  return text
    .replace(/\r\n|\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

/** Splits on a separator that is not inside double quotes. */
function splitOutsideQuotes(text: string, separator: string): ReadonlyArray<string> {
  const pieces: Array<string> = [];
  let current = "";
  let quoted = false;
  for (const character of text) {
    if (character === '"') quoted = !quoted;
    if (character === separator && !quoted) {
      pieces.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  pieces.push(current);
  return pieces;
}

function parseContentLine(line: string): ContentLine | null {
  let quoted = false;
  let valueStart = -1;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') quoted = !quoted;
    if (character === ":" && !quoted) {
      valueStart = index;
      break;
    }
  }
  if (valueStart <= 0) return null;
  const [rawName = "", ...rawParams] = splitOutsideQuotes(line.slice(0, valueStart), ";");
  const name = rawName.replace(/^.*\./, "").trim().toUpperCase();
  if (name === "") return null;
  const params = new Map<string, string>();
  for (const rawParam of rawParams) {
    const equals = rawParam.indexOf("=");
    if (equals <= 0) continue;
    params.set(rawParam.slice(0, equals).trim().toUpperCase(), unquote(rawParam.slice(equals + 1)));
  }
  return { name, params, value: line.slice(valueStart + 1) };
}

/** Closes open components until `depth` remain, so a cut-off file still yields what it holds. */
function closeDownTo(stack: Array<OpenComponent>, roots: Array<CalendarComponent>, depth: number) {
  while (stack.length > depth) {
    const done = stack.pop();
    if (done === undefined) return;
    const parent = stack.at(-1);
    if (parent === undefined) roots.push(done);
    else parent.children.push(done);
  }
}

/** Reads every component in the text. Lines it cannot read are skipped, never thrown on. */
export function parseCalendarText(text: string): ReadonlyArray<CalendarComponent> {
  const roots: Array<CalendarComponent> = [];
  const stack: Array<OpenComponent> = [];
  for (const rawLine of unfold(text)) {
    const line = parseContentLine(rawLine);
    if (line === null) continue;
    if (line.name === "BEGIN") {
      if (stack.length >= MAX_DEPTH) continue;
      stack.push({ name: line.value.trim().toUpperCase(), lines: [], children: [] });
      continue;
    }
    if (line.name === "END") {
      const closing = line.value.trim().toUpperCase();
      const index = stack.findLastIndex((component) => component.name === closing);
      if (index !== -1) closeDownTo(stack, roots, index);
      continue;
    }
    stack.at(-1)?.lines.push(line);
  }
  closeDownTo(stack, roots, 0);
  return roots;
}

/** A TEXT value with its escapes undone: `\n` is a line break, `\,` `\;` `\\` the characters. */
export function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_match, escaped: string) => {
    if (escaped === "n" || escaped === "N") return "\n";
    return escaped;
  });
}

export function firstLine(component: CalendarComponent, name: string): ContentLine | undefined {
  return component.lines.find((line) => line.name === name);
}

export function allLines(component: CalendarComponent, name: string): ReadonlyArray<ContentLine> {
  return component.lines.filter((line) => line.name === name);
}

export function findComponents(
  components: ReadonlyArray<CalendarComponent>,
  name: string,
): ReadonlyArray<CalendarComponent> {
  const found: Array<CalendarComponent> = [];
  const visit = (component: CalendarComponent) => {
    if (component.name === name) found.push(component);
    for (const child of component.children) visit(child);
  };
  for (const component of components) visit(component);
  return found;
}
