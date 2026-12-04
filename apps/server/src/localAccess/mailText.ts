import { QUOTE_HEADER, isQuotedLine, opensQuoteOrSignature } from "@maildust/shared/quotedMail";

import { decodeEntities } from "../store/messageHtml.ts";

const HIDDEN_ELEMENTS = new Set(["style", "script", "head", "title"]);
const LINE_ELEMENTS = new Set([
  "br",
  "p",
  "div",
  "tr",
  "li",
  "blockquote",
  "table",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);
const FOLLOWED_LINK = /^(https?:|mailto:|tel:)/i;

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
  let link: { readonly href: string; readonly start: number } | null = null;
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
    if (LINE_ELEMENTS.has(name)) text += "\n";
  }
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

/** What the writer wrote: the text before quoted mail or the signature delimiter. */
function ownText(text: string): string {
  const lines = text.split("\n");
  const own: Array<string> = [];
  for (const [index, line] of lines.entries()) {
    if (startsQuote(lines, index) || line.trim() === "--") break;
    own.push(line);
  }
  return own.join("\n").trim();
}

/**
 * A message body as clean text for a reader that is not a person: link targets kept, and the
 * quoted earlier messages and the signature cut unless `quotes` asks for them.
 */
export function mailText(
  body: { readonly html: string | null; readonly text: string | null },
  quotes: boolean,
): string {
  const text =
    body.html === null
      ? tidy((body.text ?? "").replace(/\r\n?/g, "\n"))
      : textOfHtml(body.html, quotes);
  return quotes ? text : ownText(text);
}
