/**
 * How mail marks the earlier messages a reply quotes and the writer's signature, shared by the
 * reader, which folds quotes away, and by readers of what the writer wrote themselves.
 */

/** The line a mail program writes above a plain-text quote. */
export const QUOTE_HEADER = /^(On .+ wrote:|-+ ?Original Message ?-+|From: .+)$/;

/** Classes mail programs give the element holding a quoted message. */
export const QUOTE_CLASS_NAMES: ReadonlyArray<string> = [
  "gmail_quote",
  "gmail_extra",
  "yahoo_quoted",
  "moz-cite-prefix",
];

/** Ids Outlook gives the start of the quoted message; everything after it is quoted. */
export const QUOTE_START_IDS: ReadonlyArray<string> = ["divRplyFwdMsg", "appendonsend"];

/** Classes mail programs give the writer's signature. */
export const SIGNATURE_CLASS_NAMES: ReadonlyArray<string> = [
  "gmail_signature",
  "moz-signature",
  "protonmail_signature_block",
  "ms-outlook-mobile-signature",
];

/** Whether a plain-text line is quoted: it starts with `>`, or is the header right above one. */
export function isQuotedLine(lines: ReadonlyArray<string>, index: number): boolean {
  const line = lines[index] ?? "";
  if (line.startsWith(">")) return true;
  return QUOTE_HEADER.test(line.trim()) && (lines[index + 1] ?? "").startsWith(">");
}

/** Whether an HTML start tag opens a quoted earlier message or the writer's signature. */
export function opensQuoteOrSignature(tag: string, name: string): boolean {
  if (name === "blockquote" && tag.includes('type="cite"')) return true;
  const marks = [
    ...QUOTE_CLASS_NAMES,
    ...SIGNATURE_CLASS_NAMES,
    ...QUOTE_START_IDS.map((id) => `id="${id}"`),
  ];
  return marks.some((mark) => tag.includes(mark));
}

function isSignatureDelimiter(line: string): boolean {
  return line === "-- " || line === "--";
}

/**
 * The plain text the writer wrote themselves: everything before the first quoted line, quote
 * header or signature delimiter.
 */
export function writtenText(text: string): string {
  const lines = text.split("\n");
  const own: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (isQuotedLine(lines, index) || QUOTE_HEADER.test(line.trim())) break;
    if (isSignatureDelimiter(line)) break;
    own.push(line);
  }
  return own.join("\n");
}
