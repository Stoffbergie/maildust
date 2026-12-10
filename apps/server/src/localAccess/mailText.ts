import { QUOTE_HEADER, isQuotedLine, opensQuoteOrSignature } from "@maildust/shared/quotedMail";

import { decodeEntities } from "../store/messageHtml.ts";

const HIDDEN_ELEMENTS = new Set(["style", "script", "head", "title"]);
const CELL_ELEMENTS = new Set(["td", "th"]);
const LINE_ELEMENTS = new Set([
  "br",
  "p",
  "div",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);
const FOLLOWED_LINK = /^(https?:|mailto:|tel:)/i;

interface TableRowState {
  readonly tableDepth: number;
  hasCell: boolean;
  cellStart: number;
  cellHasNestedTable: boolean;
  previousCellNestedTable: boolean;
}

function hasVisibleText(raw: string): boolean {
  return decodeEntities(raw).replace(/[\s\u00a0]+/g, "") !== "";
}

function endsWithBlankLineStart(text: string): boolean {
  return text === "" || /\n[ \t]*$/.test(text);
}

function hrefOf(tag: string): string | null {
  const match = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  if (match === null) return null;
  const href = (match[1] ?? match[2] ?? "").trim();
  return FOLLOWED_LINK.test(href) ? href : null;
}

function tidy(text: string): string {
  return text
    .replace(/[ \t\f\v ]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The readable text of an HTML body, each link's target written after its words. Without
 * quotes, it ends where a quoted earlier message or the writer's signature begins.
 */
function textOfHtml(html: string, quotes: boolean): string {
  const lowered = html.toLowerCase();
  let text = "";
  let link: { readonly href: string; start: number } | null = null;
  let tableDepth = 0;
  const rows: Array<TableRowState> = [];
  const currentRow = () => rows.at(-1);
  const openRow = () => {
    rows.push({
      tableDepth,
      hasCell: false,
      cellStart: -1,
      cellHasNestedTable: false,
      previousCellNestedTable: false,
    });
  };
  const finishCell = (row: TableRowState) => {
    if (row.cellStart === -1) return;
    const cellStart = row.cellStart;
    const nestedTable = row.cellHasNestedTable;
    row.cellStart = -1;
    row.cellHasNestedTable = false;
    const cellRaw = text.slice(cellStart);
    if (!hasVisibleText(cellRaw)) {
      if (link === null || link.start < cellStart) text = text.slice(0, cellStart);
      return;
    }
    if (!nestedTable) {
      const needsPipe = row.hasCell && !row.previousCellNestedTable;
      const prefix = needsPipe
        ? `${text.slice(0, cellStart).replace(/[ \t\n]+$/, "")} | `
        : text.slice(0, cellStart);
      const trimmedLeading = cellRaw.replace(/^[ \t\n]+/, "");
      const leadingRemoved = cellRaw.length - trimmedLeading.length;
      const cellBody = trimmedLeading.replace(/[ \t\n]+$/, "");
      if (link !== null && link.start >= cellStart) {
        link.start = prefix.length + Math.max(0, link.start - cellStart - leadingRemoved);
      }
      text = `${prefix}${cellBody}`;
    }
    row.hasCell = true;
    row.previousCellNestedTable = nestedTable;
  };
  const closeRow = () => {
    const row = rows.pop();
    if (row !== undefined) finishCell(row);
    if (!endsWithBlankLineStart(text)) text += "\n";
  };
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open === -1) {
      text += html.slice(index).replace(/\s+/g, " ");
      break;
    }
    text += html.slice(index, open).replace(/\s+/g, " ");
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open);
      if (close === -1) break;
      index = close + 3;
      continue;
    }
    const tagEnd = html.indexOf(">", open);
    if (tagEnd === -1) break;
    const tag = html.slice(open, tagEnd + 1);
    const closing = tag.startsWith("</");
    const name = (/^<\/?([a-z][a-z0-9]*)/i.exec(tag)?.[1] ?? "").toLowerCase();
    index = tagEnd + 1;
    if (!closing && HIDDEN_ELEMENTS.has(name)) {
      const close = lowered.indexOf(`</${name}`, index);
      if (close === -1) break;
      index = close;
      continue;
    }
    if (!closing && !quotes && opensQuoteOrSignature(tag, name)) break;
    if (name === "a" && !closing) {
      const href = hrefOf(tag);
      link = href === null ? null : { href, start: text.length };
      continue;
    }
    if (name === "a" && link !== null) {
      const words = text.slice(link.start).trim();
      const target = link.href.replace(/^(mailto|tel):/i, "");
      if (!words.includes(target)) text += ` <${link.href}>`;
      link = null;
      continue;
    }
    if (name === "table") {
      if (!closing) {
        for (const row of rows) {
          if (row.cellStart !== -1) row.cellHasNestedTable = true;
        }
        tableDepth += 1;
        text += "\n";
      } else {
        while ((currentRow()?.tableDepth ?? 0) >= tableDepth && rows.length > 0) closeRow();
        tableDepth = Math.max(0, tableDepth - 1);
        text += "\n";
      }
      continue;
    }
    if (name === "tr") {
      if (!closing) {
        if (currentRow()?.tableDepth === tableDepth) closeRow();
        if (!endsWithBlankLineStart(text)) text += "\n";
        openRow();
      } else if (currentRow()?.tableDepth === tableDepth) {
        closeRow();
      } else if (!endsWithBlankLineStart(text)) {
        text += "\n";
      }
      continue;
    }
    if (CELL_ELEMENTS.has(name)) {
      if (!closing) {
        if ((currentRow()?.tableDepth ?? -1) < tableDepth) {
          if (!endsWithBlankLineStart(text)) text += "\n";
          openRow();
        }
        const row = currentRow();
        if (row !== undefined) {
          finishCell(row);
          row.cellStart = text.length;
          row.cellHasNestedTable = false;
        }
      } else {
        const row = currentRow();
        if (row !== undefined && row.tableDepth === tableDepth) finishCell(row);
      }
      continue;
    }
    if (LINE_ELEMENTS.has(name)) text += "\n";
  }
  while (rows.length > 0) closeRow();
  return tidy(decodeEntities(text));
}

const FORWARDED_FIELD = /^(Sent|Date|Subject):/i;

/**
 * Whether a line starts quoted mail: a quoted line or the header above one, a reply's "On … wrote:"
 * line, or a "From:" line with an address followed by more of a forwarded header, never a lone
 * "From:" in the text.
 */
function startsQuote(lines: ReadonlyArray<string>, index: number): boolean {
  if (isQuotedLine(lines, index)) return true;
  const line = (lines[index] ?? "").trim();
  if (!QUOTE_HEADER.test(line)) return false;
  if (!line.startsWith("From:")) return true;
  if (!line.includes("@")) return false;
  return lines.slice(index + 1, index + 4).some((next) => FORWARDED_FIELD.test(next.trim()));
}

const TRAILER_START = /^(?:_{5,}|Sent from my |Get Outlook for )/i;

function hasReplyBelowQuotedLines(lines: ReadonlyArray<string>, quoteIndex: number): boolean {
  const opensAngleQuote =
    (lines[quoteIndex] ?? "").startsWith(">") || (lines[quoteIndex + 1] ?? "").startsWith(">");
  if (!opensAngleQuote) return false;
  let sawAngleLine = false;
  let sawBlankAfterQuote = false;
  for (let i = quoteIndex; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed === "--" || /^_{5,}$/.test(trimmed)) break;
    if (trimmed === "") {
      if (sawAngleLine) sawBlankAfterQuote = true;
      continue;
    }
    if (trimmed.startsWith(">")) {
      sawAngleLine = true;
      sawBlankAfterQuote = false;
      continue;
    }
    if (!sawAngleLine || !sawBlankAfterQuote) continue;
    if (TRAILER_START.test(trimmed)) continue;
    if (!isQuotedLine(lines, i)) return true;
  }
  return false;
}

/** What the writer wrote: the text before quoted mail or the signature delimiter. */
function ownText(text: string): string {
  const lines = text.split("\n");
  const own: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "--") break;
    if (startsQuote(lines, index)) {
      if (hasReplyBelowQuotedLines(lines, index)) {
        const sigIndex = lines.findIndex((candidate, i) => i >= index && candidate.trim() === "--");
        return (sigIndex === -1 ? lines : lines.slice(0, sigIndex)).join("\n").trim();
      }
      break;
    }
    own.push(line);
  }
  return own.join("\n").trim();
}

const FORWARD_MARKER = /^(-+ ?Forwarded message ?-+|Begin forwarded message:)$/i;

function firstLineOf(text: string): string {
  const trimmed = text.trimStart();
  const newline = trimmed.indexOf("\n");
  return (newline === -1 ? trimmed : trimmed.slice(0, newline)).trim();
}

function lastLineOf(text: string): string {
  const newline = text.lastIndexOf("\n");
  return (newline === -1 ? text : text.slice(newline + 1)).trim();
}

/**
 * A message body as clean text for a reader that is not a person: link targets kept, and the
 * quoted earlier messages and the signature cut unless `quotes` asks for them.
 */
export function mailText(
  body: { readonly html: string | null; readonly text: string | null },
  quotes: boolean,
): string {
  const plain = tidy((body.text ?? "").replace(/\r\n?/g, "\n"));
  const rawHtml = body.html !== null && body.html.trim() !== "" ? body.html : null;
  let cachedFullHtml: string | undefined;
  const fullHtml = () => {
    if (cachedFullHtml === undefined) {
      cachedFullHtml = rawHtml === null ? "" : textOfHtml(rawHtml, true);
    }
    return cachedFullHtml;
  };
  let useHtml = false;
  let text = plain;
  if (rawHtml !== null) {
    const htmlText = quotes ? fullHtml() : textOfHtml(rawHtml, false);
    if (htmlText !== "") {
      useHtml = true;
      text = htmlText;
    } else if (fullHtml() !== "" || plain === "") {
      useHtml = true;
      text = "";
    }
  }
  if (quotes) return text;
  const own = ownText(text);
  const fullText = () => (useHtml ? fullHtml() : plain);
  if (own === "" || FORWARD_MARKER.test(lastLineOf(own))) return fullText();
  if (useHtml && !/forwarded message/i.test(rawHtml ?? "")) return own;
  const full = fullText();
  if (full.startsWith(own) && FORWARD_MARKER.test(firstLineOf(full.slice(own.length)))) {
    return full;
  }
  return own;
}
