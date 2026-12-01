import { FORWARD_PREFIX, REPLY_PREFIX } from "./subjectPrefix.ts";

const MAX_PASSES = 12;
const MIN_LETTERS = 3;
const MIN_NAME_CHARACTERS = 3;

const SPACES = /\s+/g;
const KEYCAP = "[0-9#*]\\ufe0f?\\u20e3";
const EMOJI_JOINERS = "\\u200d|\\ufe0f|\\u20e3";
const EMOJI_TAGS = "[\\u{e0020}-\\u{e007f}]";
const DECORATION = "[\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\p{So}\\p{Sk}\\s–—•·|:;*~>»]";
const LEADING_DECORATION = new RegExp(
  `^(?:${KEYCAP}|${DECORATION}|${EMOJI_JOINERS}|${EMOJI_TAGS})+`,
  "u",
);
const LEADING_TAG = /^\[([^\]]{1,60})\]\s*/;
const GENERIC_TAGS = new Set([
  "notice",
  "external",
  "ext",
  "extern",
  "externe",
  "caution",
  "warning",
]);
const DIGIT = /\p{N}/u;
const LETTER = /\p{L}/gu;
const LABEL_THEN_REST = /^(.{2,60}?)(?:\s*:\s+|\s+[·|–—-]\s+)(.+)$/u;
const REST_THEN_TAIL = /^(.+\S)(?:\s*:\s+|\s+[·|–—-]\s+)(.{2,60})$/u;
const TRAILING_PARENTHESES = /^(.+\S)\s+\(([^()]{4,40})\)$/u;
const ATTRIBUTION_WORD = /^(?:from|by)\s+/i;
const COMPANY_SUFFIX = /,?\s+(?:inc\.?|ltd\.?|llc|limited|gmbh|\(pty\)\s*ltd\.?)$/i;
const SECOND_LEVEL_LABELS = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);

const MONTHS: ReadonlyArray<ReadonlyArray<string>> = [
  ["january", "jan"],
  ["february", "feb"],
  ["march", "mar"],
  ["april", "apr"],
  ["may"],
  ["june", "jun"],
  ["july", "jul"],
  ["august", "aug"],
  ["september", "sep", "sept"],
  ["october", "oct"],
  ["november", "nov"],
  ["december", "dec"],
];
const WEEKDAYS = new Set([
  "monday",
  "mon",
  "tuesday",
  "tue",
  "tues",
  "wednesday",
  "wed",
  "thursday",
  "thu",
  "thur",
  "thurs",
  "friday",
  "fri",
  "saturday",
  "sat",
  "sunday",
  "sun",
]);
const LAST_DAY_OF_MONTH = 31;
const DATE_TOKEN = /[\p{L}]+|\d+/gu;
const TIME = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?\b/gi;
const NUMERIC_DATE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const ENDS_IN_DIGIT = /\d$/;

/** What the row knows about a message besides its subject. */
export interface RowSubjectContext {
  /** The names the row shows for whoever sent it; empty in Sent and Drafts. */
  readonly senderNames: ReadonlyArray<string>;
  /** The sender's address, or null in Sent and Drafts. */
  readonly senderAddress: string | null;
  readonly messageCount: number;
  readonly receivedAt: Date;
}

function words(text: string): ReadonlyArray<string> {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

function sameWords(label: ReadonlyArray<string>, name: ReadonlyArray<string>): boolean {
  if (label.length !== name.length || label.length === 0) return false;
  return label.every((word, index) => {
    const nameWord = name[index];
    return word === nameWord || `${word}s` === nameWord;
  });
}

function domainNames(address: string | null): ReadonlyArray<string> {
  if (address === null) return [];
  const domain = address.split("@")[1];
  if (domain === undefined) return [];
  const labels = domain.toLowerCase().split(".").slice(0, -1);
  const last = labels.at(-1);
  if (last !== undefined && SECOND_LEVEL_LABELS.has(last) && labels.length > 1) labels.pop();
  const label = labels.at(-1);
  if (label === undefined) return [];
  const firstPart = label.split("-")[0] ?? label;
  return [label, firstPart];
}

function nameVariants(name: string): ReadonlyArray<string> {
  const unquoted = name
    .replace(SPACES, " ")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .trim();
  const variants = [unquoted, unquoted.replace(COMPANY_SUFFIX, "")];
  for (const joiner of [" via ", " from ", " c/o "]) {
    const at = unquoted.toLowerCase().indexOf(joiner);
    if (at > 0) {
      variants.push(unquoted.slice(0, at), unquoted.slice(at + joiner.length));
    }
  }
  const inParentheses = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(unquoted);
  if (inParentheses !== null) {
    variants.push(inParentheses[1] ?? "", inParentheses[2] ?? "");
  }
  return variants;
}

/** Each way the sender could be named in a subject, as lowercase words. */
function senderWordSets(context: RowSubjectContext): ReadonlyArray<ReadonlyArray<string>> {
  const names = context.senderNames.flatMap(nameVariants);
  return [...names, ...domainNames(context.senderAddress)]
    .map(words)
    .filter((set) => set.join("").length >= MIN_NAME_CHARACTERS);
}

function namesSender(label: string, senders: ReadonlyArray<ReadonlyArray<string>>): boolean {
  const labelWords = words(label);
  if (labelWords.join("").length < MIN_NAME_CHARACTERS) return false;
  return senders.some((sender) => sameWords(labelWords, sender));
}

function tagIsRedundant(tag: string, senders: ReadonlyArray<ReadonlyArray<string>>): boolean {
  const lowered = tag.trim().toLowerCase();
  if (GENERIC_TAGS.has(lowered)) return true;
  if (DIGIT.test(tag)) return false;
  const lastPart = tag.split("/").at(-1) ?? tag;
  return namesSender(tag, senders) || namesSender(lastPart, senders);
}

function localDay(date: Date) {
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

/**
 * "Tuesday, 01 December 2026", "Monday, 30 Nov" or "2026-11-27 01:17:45" read as a day. Every word
 * must be a whole month or weekday name, so "(Mayfield 12)" is not a date.
 */
function looseDay(text: string): { year: number | null; month: number; day: number } | null {
  const withoutTime = text.replace(TIME, " ").trim();
  const numeric = NUMERIC_DATE.exec(withoutTime);
  if (numeric !== null) {
    return { year: Number(numeric[1]), month: Number(numeric[2]), day: Number(numeric[3]) };
  }
  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;
  for (const token of withoutTime.match(DATE_TOKEN) ?? []) {
    const lowered = token.toLowerCase();
    const monthIndex = MONTHS.findIndex((names) => names.includes(lowered));
    if (/^\d{4}$/.test(token) && year === null) year = Number(token);
    else if (/^\d{1,2}$/.test(token) && day === null) day = Number(token);
    else if (/^\d{1,2}(st|nd|rd|th)$/i.test(token) && day === null) day = Number.parseInt(token);
    else if (monthIndex !== -1 && month === null) month = monthIndex + 1;
    else if (WEEKDAYS.has(lowered)) continue;
    else return null;
  }
  if (month === null || day === null) return null;
  if (day < 1 || day > LAST_DAY_OF_MONTH) return null;
  return { year, month, day };
}

function isDayOf(text: string, receivedAt: Date): boolean {
  const parsed = looseDay(text);
  if (parsed === null) return false;
  const received = localDay(receivedAt);
  if (parsed.year !== null && parsed.year !== received.year) return false;
  return parsed.month === received.month && parsed.day === received.day;
}

/** "please verify your email" after "Toptal - " reads as half a sentence on its own. */
function startsLowercase(text: string): boolean {
  const first = text.charAt(0);
  return first !== first.toUpperCase();
}

function withoutLeadingSender(
  subject: string,
  senders: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const match = LABEL_THEN_REST.exec(subject);
  if (match === null) return subject;
  const label = match[1] ?? "";
  const rest = match[2] ?? "";
  if (!namesSender(label, senders)) return subject;
  if (startsLowercase(rest)) return subject;
  return rest;
}

function withoutTrailingSender(
  subject: string,
  senders: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const match = REST_THEN_TAIL.exec(subject);
  if (match === null) return subject;
  const tail = (match[2] ?? "").replace(ATTRIBUTION_WORD, "");
  if (!namesSender(tail, senders)) return subject;
  return match[1] ?? subject;
}

function withoutOwnDate(subject: string, receivedAt: Date): string {
  const inParentheses = TRAILING_PARENTHESES.exec(subject);
  if (inParentheses !== null && isDayOf(inParentheses[2] ?? "", receivedAt)) {
    return inParentheses[1] ?? subject;
  }
  const separated = REST_THEN_TAIL.exec(subject);
  if (separated === null) return subject;
  const head = separated[1] ?? "";
  if (ENDS_IN_DIGIT.test(head)) return subject;
  if (!isDayOf(separated[2] ?? "", receivedAt)) return subject;
  return head;
}

function letterCount(text: string): number {
  return text.match(LETTER)?.length ?? 0;
}

/**
 * The subject as a list row shows it, so its few visible characters say what is particular to
 * the message: no reply prefixes (a lone forward keeps one), no leading emoji, no tag or label
 * that repeats the sender, no sender attribution at the end and no trailing date that is the
 * day it arrived. What remains keeps its wording and case; the original comes back whenever
 * cleaning would leave fewer than three letters.
 */
export function rowSubject(subject: string, context: RowSubjectContext): string {
  const original = subject.replace(SPACES, " ").trim();
  const senders = senderWordSets(context);
  let rest = original;
  let forward: string | null = null;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const before = rest;
    rest = rest.replace(LEADING_DECORATION, "");
    rest = rest.replace(REPLY_PREFIX, "");
    const forwardPrefix = FORWARD_PREFIX.exec(rest);
    if (forwardPrefix !== null) {
      forward ??= forwardPrefix[0].trim();
      rest = rest.slice(forwardPrefix[0].length);
    }
    const tag = LEADING_TAG.exec(rest);
    if (tag !== null && tagIsRedundant(tag[1] ?? "", senders)) {
      rest = rest.slice(tag[0].length);
    }
    if (rest === before) break;
  }
  rest = withoutLeadingSender(rest, senders);
  rest = withoutTrailingSender(rest, senders);
  rest = withoutOwnDate(rest, context.receivedAt);
  if (letterCount(rest) < MIN_LETTERS) return original;
  if (forward !== null && context.messageCount === 1) return `${forward} ${rest}`;
  return rest;
}
