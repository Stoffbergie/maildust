// @effect-diagnostics globalDate:off -- A deadline is a calendar day in the owner's own time zone, which local Date arithmetic expresses directly.
import type { CalendarInvite, MessageDetail } from "@mailbridge/contracts";
import {
  type TimeToken,
  addDays,
  daysBetween,
  isMark,
  isOrdinalSuffix,
  isRealDate,
  isWord,
  localDateKey,
  monthOf,
  nextMonthDayOnOrAfter,
  nextWeekdayOnOrAfter,
  startOfDay,
  tokenizeTimeWords,
  weekdayOf,
} from "@mailbridge/shared/timeWords";
import {
  QUOTE_CLASS_NAMES,
  QUOTE_START_IDS,
  SIGNATURE_CLASS_NAMES,
  writtenText,
} from "@mailbridge/shared/quotedMail";

/** Only the top of a message is read: a deadline worth acting on is stated early. */
const MAX_TEXT_CHARACTERS = 3_000;
const MAX_HTML_CHARACTERS = 30_000;
const MAX_TOKENS = 900;
const MAX_FILLERS = 3;
const MAX_DAYS_AHEAD = 365;
const MAX_DAYS_BEHIND = 61;
const FRIDAY = 5;

const TRIGGERS = new Set([
  "due",
  "by",
  "before",
  "deadline",
  "expires",
  "expiring",
  "expire",
  "until",
  "till",
]);
const FILLERS = new Set(["on", "the", "is", "date", "this", "at", "of", "be"]);
const HIDDEN_ELEMENTS = new Set(["style", "script", "head", "title"]);
const LINE_ELEMENTS = new Set(["br", "p", "div", "tr", "li", "blockquote"]);
const NEGATIONS = new Set(["not", "never", "no", "nor"]);

export interface DeadlineInput {
  readonly subject: string;
  readonly text: string;
  readonly receivedAt: Date;
  readonly invite: CalendarInvite | undefined;
  readonly now: Date;
}

interface Found {
  readonly day: Date;
  readonly next: number;
}

/** Whether a tag opens a quoted earlier message or the writer's signature. */
function endsWrittenText(tag: string, name: string): boolean {
  if (name === "blockquote" && tag.includes('type="cite"')) return true;
  const marks = [
    ...QUOTE_CLASS_NAMES,
    ...SIGNATURE_CLASS_NAMES,
    ...QUOTE_START_IDS.map((id) => `id="${id}"`),
  ];
  return marks.some((mark) => tag.includes(mark));
}

/**
 * The visible text at the top of an HTML body, in one forward walk: tags are dropped, the contents
 * of style, script, head and title elements are skipped, and it ends where a quoted earlier
 * message or the writer's signature begins. Never backtracks.
 */
export function leadingTextOfHtml(html: string): string {
  const source = html.slice(0, MAX_HTML_CHARACTERS);
  const lowered = source.toLowerCase();
  let text = "";
  let index = 0;
  while (index < source.length && text.length < MAX_TEXT_CHARACTERS) {
    const character = source.charAt(index);
    if (character !== "<") {
      text += character;
      index += 1;
      continue;
    }
    let nameEnd = index + 1;
    while (
      nameEnd < source.length &&
      nameEnd - index < 12 &&
      /[a-zA-Z]/.test(source.charAt(nameEnd))
    ) {
      nameEnd += 1;
    }
    const name = source.slice(index + 1, nameEnd).toLowerCase();
    if (HIDDEN_ELEMENTS.has(name)) {
      const close = lowered.indexOf(`</${name}`, nameEnd);
      if (close === -1) break;
      index = close + name.length + 2;
    }
    const tagEnd = source.indexOf(">", index);
    if (tagEnd === -1) break;
    if (endsWrittenText(source.slice(index, tagEnd + 1), name)) break;
    text += LINE_ELEMENTS.has(name) ? "\n" : " ";
    index = tagEnd + 1;
  }
  return text
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .slice(0, MAX_TEXT_CHARACTERS);
}

function skipFillers(tokens: ReadonlyArray<TimeToken>, at: number): number {
  let next = at;
  let skipped = 0;
  while (skipped < MAX_FILLERS) {
    const token = tokens[next];
    const isFiller =
      (token?.kind === "word" && FILLERS.has(token.text)) ||
      isMark(token, ":") ||
      isMark(token, "-");
    if (!isFiller) break;
    next += 1;
    skipped += 1;
  }
  return next;
}

function skipComma(tokens: ReadonlyArray<TimeToken>, at: number): number {
  return isMark(tokens[at], ",") ? at + 1 : at;
}

function readEnd(tokens: ReadonlyArray<TimeToken>, at: number, received: Date): Found | null {
  if (isWord(tokens[at], "eod")) return { day: received, next: at + 1 };
  if (!isWord(tokens[at], "end")) return null;
  let next = at + 1;
  if (isWord(tokens[next], "of")) next += 1;
  if (isWord(tokens[next], "the", "this")) next += 1;
  const what = tokens[next];
  if (isWord(what, "day")) return { day: received, next: next + 1 };
  if (isWord(what, "week")) {
    if (received.getDay() === 0 || received.getDay() === 6) return null;
    return { day: nextWeekdayOnOrAfter(received, FRIDAY), next: next + 1 };
  }
  if (isWord(what, "month")) {
    const last = new Date(received.getFullYear(), received.getMonth() + 1, 0);
    return { day: last, next: next + 1 };
  }
  return null;
}

function readIsoDate(tokens: ReadonlyArray<TimeToken>, at: number): Found | null {
  const year = tokens[at];
  const month = tokens[at + 2];
  const day = tokens[at + 4];
  if (year?.kind !== "number" || year.digits !== 4) return null;
  if (!isMark(tokens[at + 1], "-") || !isMark(tokens[at + 3], "-")) return null;
  if (month?.kind !== "number" || day?.kind !== "number") return null;
  if (!isRealDate(year.value, month.value - 1, day.value)) return null;
  return { day: new Date(year.value, month.value - 1, day.value), next: at + 5 };
}

function readMonthDay(tokens: ReadonlyArray<TimeToken>, at: number, received: Date): Found | null {
  let month: number | null = null;
  let day: number | null = null;
  let next = at;
  const monthFirst = monthOf(tokens[at]);
  const afterMonth = tokens[at + 1];
  if (monthFirst !== null && afterMonth?.kind === "number" && afterMonth.digits <= 2) {
    month = monthFirst;
    day = afterMonth.value;
    next = at + 2;
    if (isOrdinalSuffix(tokens[next])) next += 1;
  } else {
    const dayFirst = tokens[at];
    let monthAt = at + 1;
    if (isOrdinalSuffix(tokens[monthAt])) monthAt += 1;
    if (isWord(tokens[monthAt], "of")) monthAt += 1;
    const monthAfter = monthOf(tokens[monthAt]);
    if (dayFirst?.kind === "number" && dayFirst.digits <= 2 && monthAfter !== null) {
      month = monthAfter;
      day = dayFirst.value;
      next = monthAt + 1;
    }
  }
  if (month === null || day === null) return null;
  const yearAt = skipComma(tokens, next);
  const year = tokens[yearAt];
  if (year?.kind === "number" && year.digits === 4) {
    if (!isRealDate(year.value, month, day)) return null;
    return { day: new Date(year.value, month, day), next: yearAt + 1 };
  }
  const date = nearestMonthDay(received, month, day);
  return date === null ? null : { day: date, next };
}

/**
 * A month and day with no year, as the email most likely meant it: this year's, unless that fell
 * within the two months before the email arrived, which makes it past, or longer before, which
 * makes it next year's.
 */
function nearestMonthDay(received: Date, month: number, day: number): Date | null {
  const year = received.getFullYear();
  if (!isRealDate(year, month, day)) return nextMonthDayOnOrAfter(received, month, day);
  const thisYear = new Date(year, month, day);
  const behind = daysBetween(thisYear, received);
  if (behind <= 0) return thisYear;
  if (behind <= MAX_DAYS_BEHIND) return null;
  return nextMonthDayOnOrAfter(received, month, day);
}

/** A weekday followed by a capitalised word is more likely a name, as in "by Friday Jones". */
function startsName(token: TimeToken | undefined): boolean {
  return token?.kind === "word" && token.capitalized && monthOf(token) === null;
}

/** Whether a month and day are written here, whether or not they make a date that counts. */
function startsMonthDay(tokens: ReadonlyArray<TimeToken>, at: number): boolean {
  const first = tokens[at];
  if (monthOf(first) !== null) return tokens[at + 1]?.kind === "number";
  if (first?.kind !== "number" || first.digits > 2) return false;
  let monthAt = at + 1;
  if (isOrdinalSuffix(tokens[monthAt])) monthAt += 1;
  if (isWord(tokens[monthAt], "of")) monthAt += 1;
  return monthOf(tokens[monthAt]) !== null;
}

function readWeekday(tokens: ReadonlyArray<TimeToken>, at: number, received: Date): Found | null {
  const skipsToday = isWord(tokens[at], "next");
  const weekdayAt = skipsToday ? at + 1 : at;
  const weekday = weekdayOf(tokens[weekdayAt]);
  if (weekday === null) return null;
  const next = weekdayAt + 1;
  const dateAt = skipComma(tokens, next);
  const stated = readMonthDay(tokens, dateAt, received);
  if (stated !== null) {
    if (stated.day.getDay() !== weekday) return null;
    return stated;
  }
  if (startsMonthDay(tokens, dateAt)) return null;
  if (startsName(tokens[next])) return null;
  const from = skipsToday ? addDays(received, 1) : received;
  return { day: nextWeekdayOnOrAfter(from, weekday), next };
}

function readDate(tokens: ReadonlyArray<TimeToken>, at: number, received: Date): Found | null {
  if (isWord(tokens[at], "today", "tonight")) return { day: received, next: at + 1 };
  if (isWord(tokens[at], "tomorrow")) return { day: addDays(received, 1), next: at + 1 };
  return (
    readEnd(tokens, at, received) ??
    readWeekday(tokens, at, received) ??
    readIsoDate(tokens, at) ??
    readMonthDay(tokens, at, received)
  );
}

function isPlausible(day: Date, now: Date): boolean {
  const ahead = daysBetween(startOfDay(now), day);
  return ahead >= 0 && ahead <= MAX_DAYS_AHEAD;
}

/** Whether the words just before a trigger deny it, as in "not due" or "isn't due". */
function isNegated(tokens: ReadonlyArray<TimeToken>, index: number): boolean {
  for (const back of [1, 2]) {
    const token = tokens[index - back];
    if (token?.kind !== "word") continue;
    if (NEGATIONS.has(token.text)) return true;
    const before = tokens[index - back - 1];
    if (token.text === "t" && before?.kind === "word" && before.text.endsWith("n")) return true;
  }
  return false;
}

function scan(text: string, received: Date, now: Date): Date | null {
  const tokens = tokenizeTimeWords(text, MAX_TOKENS);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== "word") continue;
    const isTrigger =
      TRIGGERS.has(token.text) || (token.text === "ends" && isWord(tokens[index + 1], "on"));
    if (!isTrigger || isNegated(tokens, index)) continue;
    const found = readDate(tokens, skipFillers(tokens, index + 1), received);
    if (found !== null && isPlausible(found.day, now)) return found.day;
  }
  return null;
}

function inviteDay(invite: CalendarInvite | undefined): Date | null {
  if (invite === undefined || invite.start === null) return null;
  if (invite.method === "cancel" || invite.method === "reply") return null;
  if (invite.status === "cancelled") return null;
  if (invite.allDay) {
    const [year, month, day] = invite.start.split("-").map(Number);
    if (year === undefined || month === undefined || day === undefined) return null;
    if (!isRealDate(year, month - 1, day)) return null;
    return new Date(year, month - 1, day);
  }
  const start = new Date(invite.start);
  if (Number.isNaN(start.getTime())) return null;
  return startOfDay(start);
}

/**
 * The day an email says something is due, in the local time zone, or null. A calendar invite's
 * start decides; otherwise the subject, then the top of what the writer wrote themselves, above
 * any quoted earlier message and the signature, are read for a plain phrase such as "due Friday",
 * "renew by December 4" or "expires end of month", where a weekday or "tomorrow" counts from the
 * day the email arrived. A date already past, more than a year away, denied ("not due Friday") or
 * not right after one of those words is not a deadline, and a written date that does not count
 * never falls back to its weekday: missing one beats inventing one.
 */
export function findDeadline(input: DeadlineInput): string | null {
  const received = startOfDay(input.receivedAt);
  const fromInvite = inviteDay(input.invite);
  if (fromInvite !== null) {
    return isPlausible(fromInvite, input.now) ? localDateKey(fromInvite) : null;
  }
  const fromSubject = scan(input.subject.slice(0, 400), received, input.now);
  if (fromSubject !== null) return localDateKey(fromSubject);
  const written = writtenText(input.text.slice(0, MAX_TEXT_CHARACTERS));
  const fromText = scan(written, received, input.now);
  return fromText === null ? null : localDateKey(fromText);
}

function readableText(detail: MessageDetail): string {
  const text = detail.body.text;
  if (text !== null && text.trim() !== "") return text.slice(0, MAX_TEXT_CHARACTERS);
  const html = detail.body.html;
  return html === null ? "" : leadingTextOfHtml(html);
}

/** Adds the deadline the message states, when it states one that is still ahead. */
export function withDeadline(detail: MessageDetail, nowMillis: number): MessageDetail {
  const dueOn = findDeadline({
    subject: detail.summary.subject,
    text: readableText(detail),
    receivedAt: new Date(detail.summary.receivedAt),
    invite: detail.invite,
    now: new Date(nowMillis),
  });
  if (dueOn === null) return detail;
  return { ...detail, deadline: { dueOn } };
}
