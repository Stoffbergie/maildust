// @effect-diagnostics globalDate:off -- Snooze times and deadlines are local calendar days and clock times in the owner's own time zone, which local Date arithmetic expresses directly.
/**
 * A small tokenizer for times and dates written in words, shared by the snooze field and the
 * deadline finder. It walks the text once, character by character, with no regular expressions
 * over the input, and stops at a fixed number of tokens, so hostile text cannot make it slow.
 */

export type TimeToken =
  | {
      readonly kind: "word";
      readonly text: string;
      readonly start: number;
      /** Whether it was written with a capital first letter. */
      readonly capitalized: boolean;
    }
  | {
      readonly kind: "number";
      readonly value: number;
      readonly digits: number;
      readonly start: number;
    }
  | { readonly kind: "mark"; readonly text: string; readonly start: number };

const MAX_NUMBER_DIGITS = 4;
const MAX_WORD_LENGTH = 24;
const MARKS = new Set([":", ",", ".", "/", "-"]);

function isDigit(character: string): boolean {
  return character >= "0" && character <= "9";
}

function isLetter(character: string): boolean {
  return character.toLowerCase() !== character.toUpperCase();
}

/**
 * Words (lower-cased letters), numbers of up to four digits, and the marks `: , . / -`, in order.
 * Anything else separates tokens. A longer run of digits or letters is kept as one word that
 * matches nothing, so it can never be mistaken for a date.
 */
export function tokenizeTimeWords(text: string, maxTokens: number): ReadonlyArray<TimeToken> {
  const tokens: Array<TimeToken> = [];
  let index = 0;
  while (index < text.length && tokens.length < maxTokens) {
    const character = text.charAt(index);
    if (isDigit(character)) {
      const start = index;
      while (index < text.length && isDigit(text.charAt(index))) index += 1;
      const digits = index - start;
      if (digits > MAX_NUMBER_DIGITS) {
        tokens.push({ kind: "word", text: "", start, capitalized: false });
      } else {
        tokens.push({ kind: "number", value: Number(text.slice(start, index)), digits, start });
      }
      continue;
    }
    if (isLetter(character)) {
      const start = index;
      while (index < text.length && isLetter(text.charAt(index))) index += 1;
      const original = text.slice(start, index);
      const word = original.length > MAX_WORD_LENGTH ? "" : original.toLowerCase();
      const capitalized = character !== character.toLowerCase();
      tokens.push({ kind: "word", text: word, start, capitalized });
      continue;
    }
    if (MARKS.has(character)) tokens.push({ kind: "mark", text: character, start: index });
    index += 1;
  }
  return tokens;
}

const MONTHS: ReadonlyMap<string, number> = new Map([
  ["jan", 0],
  ["january", 0],
  ["feb", 1],
  ["february", 1],
  ["mar", 2],
  ["march", 2],
  ["apr", 3],
  ["april", 3],
  ["may", 4],
  ["jun", 5],
  ["june", 5],
  ["jul", 6],
  ["july", 6],
  ["aug", 7],
  ["august", 7],
  ["sep", 8],
  ["sept", 8],
  ["september", 8],
  ["oct", 9],
  ["october", 9],
  ["nov", 10],
  ["november", 10],
  ["dec", 11],
  ["december", 11],
]);

const WEEKDAYS: ReadonlyMap<string, number> = new Map([
  ["sun", 0],
  ["sunday", 0],
  ["mon", 1],
  ["monday", 1],
  ["tue", 2],
  ["tues", 2],
  ["tuesday", 2],
  ["wed", 3],
  ["weds", 3],
  ["wednesday", 3],
  ["thu", 4],
  ["thur", 4],
  ["thurs", 4],
  ["thursday", 4],
  ["fri", 5],
  ["friday", 5],
  ["sat", 6],
  ["saturday", 6],
]);

const ORDINAL_SUFFIXES = new Set(["st", "nd", "rd", "th"]);

/** The month a word names, 0 for January, or null. */
export function monthOf(token: TimeToken | undefined): number | null {
  if (token?.kind !== "word") return null;
  return MONTHS.get(token.text) ?? null;
}

/** The weekday a word names, 0 for Sunday, or null. */
export function weekdayOf(token: TimeToken | undefined): number | null {
  if (token?.kind !== "word") return null;
  return WEEKDAYS.get(token.text) ?? null;
}

export function isWord(token: TimeToken | undefined, ...words: ReadonlyArray<string>): boolean {
  return token?.kind === "word" && words.includes(token.text);
}

export function isMark(token: TimeToken | undefined, mark: string): boolean {
  return token?.kind === "mark" && token.text === mark;
}

export function isOrdinalSuffix(token: TimeToken | undefined): boolean {
  return token?.kind === "word" && ORDINAL_SUFFIXES.has(token.text);
}

/** Midnight at the start of a day in the local time zone. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The same local time of day, a whole number of calendar days later. */
export function addDays(date: Date, days: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + days,
    date.getHours(),
    date.getMinutes(),
  );
}

const LONGEST_CLOCK_CHANGE_MINUTES = 180;

/**
 * A local day at a local time. On a day the clocks go forward, a time that does not exist becomes
 * the first time after it that does, on the same day; a time that happens twice is the first.
 */
export function atTime(day: Date, hours: number, minutes: number): Date {
  const wanted = hours * 60 + minutes;
  for (let shift = 0; shift <= LONGEST_CLOCK_CHANGE_MINUTES; shift += 1) {
    const candidate = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      hours,
      minutes + shift,
    );
    const shown = candidate.getHours() * 60 + candidate.getMinutes();
    if (candidate.getDate() === day.getDate() && shown === wanted + shift) return candidate;
  }
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
}

/** Whether a day of the month exists in that month of that year. */
export function isRealDate(year: number, month: number, day: number): boolean {
  if (day < 1 || day > 31 || month < 0 || month > 11) return false;
  const date = new Date(year, month, day);
  return date.getMonth() === month && date.getDate() === day;
}

/** The first day on or after `from` that falls on `weekday`. */
export function nextWeekdayOnOrAfter(from: Date, weekday: number): Date {
  const day = startOfDay(from);
  const ahead = (weekday - day.getDay() + 7) % 7;
  return addDays(day, ahead);
}

/** The first date with this month and day on or after `from`, this year or next. */
export function nextMonthDayOnOrAfter(from: Date, month: number, day: number): Date | null {
  const today = startOfDay(from);
  for (const year of [today.getFullYear(), today.getFullYear() + 1]) {
    if (!isRealDate(year, month, day)) continue;
    const candidate = new Date(year, month, day);
    if (candidate.getTime() >= today.getTime()) return candidate;
  }
  return null;
}

/** A local day as `2026-12-04`. */
export function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local midnight a `2026-12-04` key names, or null when it is not a real day. */
export function dateFromKey(key: string): Date | null {
  const parts = key.split("-");
  if (parts.length !== 3) return null;
  const [year, month, day] = parts.map(Number);
  if (year === undefined || month === undefined || day === undefined) return null;
  if (!isRealDate(year, month - 1, day)) return null;
  return new Date(year, month - 1, day);
}

/** Whole calendar days from one local day to another, counting across clock changes. */
export function daysBetween(from: Date, to: Date): number {
  const start = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const end = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end - start) / 86_400_000);
}
