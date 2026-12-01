// @effect-diagnostics globalDate:off -- Snooze times and deadlines are local calendar days and clock times in the owner's own time zone, which local Date arithmetic expresses directly.
import {
  type TimeToken,
  addDays,
  atTime,
  dateFromKey,
  daysBetween,
  isMark,
  isOrdinalSuffix,
  isRealDate,
  isWord,
  monthOf,
  nextMonthDayOnOrAfter,
  nextWeekdayOnOrAfter,
  startOfDay,
  tokenizeTimeWords,
  weekdayOf,
} from "./timeWords.ts";

/** The longest snooze time that is read; anything after it is ignored. */
export const MAX_SNOOZE_INPUT = 64;
const MAX_SNOOZE_TOKENS = 16;
const MORNING_HOUR = 8;
const TONIGHT_HOUR = 20;
const MONDAY = 1;
const HOUR_MILLIS = 3_600_000;
const MINUTE_MILLIS = 60_000;
const MAX_AHEAD_DAYS = 3_660;

type SnoozeChoiceId =
  | "beforeDue"
  | "inTwoHours"
  | "tonight"
  | "tomorrow"
  | "inThreeDays"
  | "nextWeek";

export interface SnoozeChoice {
  readonly id: SnoozeChoiceId;
  readonly label: string;
  readonly wakeAt: Date;
  /** Set for "Before it is due": the day the email says it is due. */
  readonly dueOn: string | null;
}

function wholeMinute(millis: number): Date {
  return new Date(Math.floor(millis / MINUTE_MILLIS) * MINUTE_MILLIS);
}

/**
 * The times the snooze menu offers at `now`, in order. "Before it is due" leads when the email is
 * due at least two days from now; "Tonight" appears only while 8:00 PM is an hour or more away.
 */
export function snoozeChoices(now: Date, dueOn: string | null): ReadonlyArray<SnoozeChoice> {
  const today = startOfDay(now);
  const choices: Array<SnoozeChoice> = [];
  const due = dueOn === null ? null : dateFromKey(dueOn);
  if (due !== null && daysBetween(today, due) >= 2) {
    choices.push({
      id: "beforeDue",
      label: "Before it is due",
      wakeAt: atTime(addDays(due, -1), MORNING_HOUR, 0),
      dueOn,
    });
  }
  choices.push({
    id: "inTwoHours",
    label: "In 2 hours",
    wakeAt: wholeMinute(now.getTime() + 2 * HOUR_MILLIS),
    dueOn: null,
  });
  const tonight = atTime(today, TONIGHT_HOUR, 0);
  if (tonight.getTime() - now.getTime() >= HOUR_MILLIS) {
    choices.push({ id: "tonight", label: "Tonight", wakeAt: tonight, dueOn: null });
  }
  choices.push({
    id: "tomorrow",
    label: "Tomorrow",
    wakeAt: atTime(addDays(today, 1), MORNING_HOUR, 0),
    dueOn: null,
  });
  choices.push({
    id: "inThreeDays",
    label: "In 3 days",
    wakeAt: atTime(addDays(today, 3), MORNING_HOUR, 0),
    dueOn: null,
  });
  const nextMonday = nextWeekdayOnOrAfter(addDays(today, 1), MONDAY);
  choices.push({
    id: "nextWeek",
    label: "Next week",
    wakeAt: atTime(nextMonday, MORNING_HOUR, 0),
    dueOn: null,
  });
  return choices;
}

interface Parsed<A> {
  readonly value: A;
  readonly next: number;
}

interface ClockTime {
  readonly hours: number;
  readonly minutes: number;
  /** True when the hour came with no am or pm and no minutes, so it could be either. */
  readonly bareHour: boolean;
  /** True for midnight, which ends the day it is said of: 12:00 AM of the next one. */
  readonly nextDay: boolean;
}

type DayPart =
  | { readonly kind: "date"; readonly day: Date; readonly evening: boolean }
  | { readonly kind: "weekday"; readonly weekday: number; readonly skipToday: boolean };

const FILLER_WORDS = new Set(["at", "on", "the", "this", "in", "for", "until", "till"]);
const NAMED_TIMES: ReadonlyMap<string, ClockTime> = new Map([
  ["noon", { hours: 12, minutes: 0, bareHour: false, nextDay: false }],
  ["midday", { hours: 12, minutes: 0, bareHour: false, nextDay: false }],
  ["midnight", { hours: 0, minutes: 0, bareHour: false, nextDay: true }],
  ["morning", { hours: MORNING_HOUR, minutes: 0, bareHour: false, nextDay: false }],
  ["afternoon", { hours: 14, minutes: 0, bareHour: false, nextDay: false }],
  ["evening", { hours: 18, minutes: 0, bareHour: false, nextDay: false }],
  ["night", { hours: TONIGHT_HOUR, minutes: 0, bareHour: false, nextDay: false }],
]);

type Unit = "minute" | "hour" | "day" | "week" | "month";
const UNITS: ReadonlyMap<string, Unit> = new Map([
  ["m", "minute"],
  ["min", "minute"],
  ["mins", "minute"],
  ["minute", "minute"],
  ["minutes", "minute"],
  ["h", "hour"],
  ["hr", "hour"],
  ["hrs", "hour"],
  ["hour", "hour"],
  ["hours", "hour"],
  ["d", "day"],
  ["day", "day"],
  ["days", "day"],
  ["w", "week"],
  ["wk", "week"],
  ["wks", "week"],
  ["week", "week"],
  ["weeks", "week"],
  ["month", "month"],
  ["months", "month"],
]);

function meaningfulTokens(input: string): ReadonlyArray<TimeToken> {
  const tokens = tokenizeTimeWords(input.slice(0, MAX_SNOOZE_INPUT), MAX_SNOOZE_TOKENS);
  return tokens.filter((token) => {
    if (token.kind === "mark") return token.text === ":";
    if (token.kind === "word") return !FILLER_WORDS.has(token.text);
    return true;
  });
}

function parseClock(tokens: ReadonlyArray<TimeToken>, at: number): Parsed<ClockTime> | null {
  const first = tokens[at];
  if (first?.kind === "word") {
    const named = NAMED_TIMES.get(first.text);
    return named === undefined ? null : { value: named, next: at + 1 };
  }
  if (first?.kind !== "number" || first.digits > 2) return null;
  let hours = first.value;
  let minutes = 0;
  let next = at + 1;
  let hasMinutes = false;
  const minuteToken = tokens[next + 1];
  if (isMark(tokens[next], ":") && minuteToken?.kind === "number" && minuteToken.digits === 2) {
    minutes = minuteToken.value;
    hasMinutes = true;
    next += 2;
  }
  const suffix = tokens[next];
  const isMorning = isWord(suffix, "am", "a");
  const isAfternoon = isWord(suffix, "pm", "p");
  if (isMorning || isAfternoon) {
    if (hours < 1 || hours > 12) return null;
    next += 1;
    if (isMorning && hours === 12) hours = 0;
    if (isAfternoon && hours !== 12) hours += 12;
  }
  if (hours > 23 || minutes > 59) return null;
  const bareHour = !isMorning && !isAfternoon && !hasMinutes;
  return { value: { hours, minutes, bareHour, nextDay: false }, next };
}

function parseMonthDay(
  tokens: ReadonlyArray<TimeToken>,
  at: number,
  now: Date,
): Parsed<Date> | null {
  const monthFirst = monthOf(tokens[at]);
  const dayAfterMonth = tokens[at + 1];
  let month: number | null = null;
  let day: number | null = null;
  let next = at;
  if (monthFirst !== null && dayAfterMonth?.kind === "number" && dayAfterMonth.digits <= 2) {
    month = monthFirst;
    day = dayAfterMonth.value;
    next = at + 2;
  } else {
    const dayFirst = tokens[at];
    const ordinal = isOrdinalSuffix(tokens[at + 1]) ? 1 : 0;
    const monthAfterDay = monthOf(tokens[at + 1 + ordinal]);
    if (dayFirst?.kind === "number" && dayFirst.digits <= 2 && monthAfterDay !== null) {
      month = monthAfterDay;
      day = dayFirst.value;
      next = at + 2 + ordinal;
    }
  }
  if (month === null || day === null) return null;
  if (monthFirst !== null && isOrdinalSuffix(tokens[next])) next += 1;
  const yearToken = tokens[next];
  if (yearToken?.kind === "number" && yearToken.digits === 4) {
    if (!isRealDate(yearToken.value, month, day)) return null;
    return { value: new Date(yearToken.value, month, day), next: next + 1 };
  }
  const date = nextMonthDayOnOrAfter(now, month, day);
  return date === null ? null : { value: date, next };
}

function parseDay(tokens: ReadonlyArray<TimeToken>, at: number, now: Date): Parsed<DayPart> | null {
  const token = tokens[at];
  const today = startOfDay(now);
  if (isWord(token, "today")) {
    return { value: { kind: "date", day: today, evening: false }, next: at + 1 };
  }
  if (isWord(token, "tonight")) {
    return { value: { kind: "date", day: today, evening: true }, next: at + 1 };
  }
  if (isWord(token, "tomorrow", "tmrw", "tmr", "tom")) {
    return { value: { kind: "date", day: addDays(today, 1), evening: false }, next: at + 1 };
  }
  if (isWord(token, "next")) {
    if (isWord(tokens[at + 1], "week")) {
      return { value: { kind: "weekday", weekday: MONDAY, skipToday: true }, next: at + 2 };
    }
    const weekday = weekdayOf(tokens[at + 1]);
    if (weekday === null) return null;
    return { value: { kind: "weekday", weekday, skipToday: true }, next: at + 2 };
  }
  const weekday = weekdayOf(token);
  if (weekday !== null) {
    return { value: { kind: "weekday", weekday, skipToday: false }, next: at + 1 };
  }
  const monthDay = parseMonthDay(tokens, at, now);
  if (monthDay === null) return null;
  return { value: { kind: "date", day: monthDay.value, evening: false }, next: monthDay.next };
}

function parseRelative(tokens: ReadonlyArray<TimeToken>, now: Date): Date | null {
  const amountToken = tokens[0];
  const unitToken = tokens[1];
  if (tokens.length !== 2 || unitToken?.kind !== "word") return null;
  let amount: number | null = null;
  if (amountToken?.kind === "number") amount = amountToken.value;
  if (isWord(amountToken, "a", "an", "one")) amount = 1;
  const unit = UNITS.get(unitToken.text);
  if (amount === null || amount < 1 || unit === undefined) return null;
  const today = startOfDay(now);
  switch (unit) {
    case "minute":
      return wholeMinute(now.getTime() + amount * MINUTE_MILLIS);
    case "hour":
      return wholeMinute(now.getTime() + amount * HOUR_MILLIS);
    case "day":
      return atTime(addDays(today, amount), MORNING_HOUR, 0);
    case "week":
      return atTime(addDays(today, amount * 7), MORNING_HOUR, 0);
    case "month": {
      const lastDay = new Date(today.getFullYear(), today.getMonth() + amount + 1, 0).getDate();
      const day = Math.min(today.getDate(), lastDay);
      const target = new Date(today.getFullYear(), today.getMonth() + amount, day);
      return atTime(target, MORNING_HOUR, 0);
    }
  }
}

/** A bare hour reads as the next sensible one: evening after "tonight", else 7 to 11 is morning. */
function resolveHours(clock: ClockTime, evening: boolean): number {
  if (!clock.bareHour || clock.hours === 0 || clock.hours > 12) return clock.hours;
  if (clock.hours === 12) return 12;
  if (evening) return clock.hours + 12;
  return clock.hours >= 7 ? clock.hours : clock.hours + 12;
}

/** A clock time on a day; midnight is the start of the day after. */
function clockOn(day: Date, clock: ClockTime, evening: boolean): Date {
  const onDay = clock.nextDay ? addDays(day, 1) : day;
  return atTime(onDay, resolveHours(clock, evening), clock.minutes);
}

function resolveDay(day: DayPart, clock: ClockTime | null, now: Date): Date {
  if (day.kind === "date") {
    if (clock !== null) return clockOn(day.day, clock, day.evening);
    const defaultHour = day.evening ? TONIGHT_HOUR : MORNING_HOUR;
    return atTime(day.day, defaultHour, 0);
  }
  const at = (onDay: Date) =>
    clock === null ? atTime(onDay, MORNING_HOUR, 0) : clockOn(onDay, clock, false);
  const today = startOfDay(now);
  const coming = nextWeekdayOnOrAfter(today, day.weekday);
  const isToday = coming.getTime() === today.getTime();
  const todayStillAhead = at(today).getTime() > now.getTime();
  if (isToday && (day.skipToday || !todayStillAhead)) return at(addDays(coming, 7));
  return at(coming);
}

/**
 * The time a typed snooze means, in the local time zone, or null when it means nothing that is
 * still ahead. Reads "fri 3pm", "tomorrow 9", "2 weeks", "3 days", "jan 5", "5 jan 10:30",
 * "next monday", "tonight" and the like; a day with no time means 8:00 AM.
 */
export function parseSnoozeTime(input: string, now: Date): Date | null {
  const tokens = meaningfulTokens(input);
  if (tokens.length === 0) return null;
  const relative = parseRelative(tokens, now);
  let result: Date | null = relative;
  if (result === null) {
    let day: DayPart | null = null;
    let clock: ClockTime | null = null;
    let at = 0;
    while (at < tokens.length) {
      const dayPart: Parsed<DayPart> | null = day === null ? parseDay(tokens, at, now) : null;
      if (dayPart !== null) {
        day = dayPart.value;
        at = dayPart.next;
        continue;
      }
      const clockPart: Parsed<ClockTime> | null = clock === null ? parseClock(tokens, at) : null;
      if (clockPart !== null) {
        clock = clockPart.value;
        at = clockPart.next;
        continue;
      }
      return null;
    }
    if (day !== null) {
      result = resolveDay(day, clock, now);
    } else if (clock !== null && !clock.bareHour) {
      const today = startOfDay(now);
      const todayAt = clockOn(today, clock, false);
      result =
        todayAt.getTime() > now.getTime() ? todayAt : clockOn(addDays(today, 1), clock, false);
    }
  }
  if (result === null) return null;
  if (result.getTime() <= now.getTime()) return null;
  if (daysBetween(now, result) > MAX_AHEAD_DAYS) return null;
  return result;
}
