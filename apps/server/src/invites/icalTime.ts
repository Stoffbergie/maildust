import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import {
  type CalendarComponent,
  type ContentLine,
  allLines,
  findComponents,
  firstLine,
} from "./icalendar.ts";

/** A wall-clock time as the calendar wrote it, before any zone is applied. */
export interface LocalFields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** A `DTSTART` or `DTEND` read: a calendar date, or an instant in UTC milliseconds. */
export type CalendarTime =
  | { readonly _tag: "date"; readonly fields: LocalFields }
  | { readonly _tag: "instant"; readonly utcMillis: number; readonly fields: LocalFields };

export type TimeResult =
  | { readonly _tag: "ok"; readonly time: CalendarTime }
  | { readonly _tag: "failed"; readonly reason: string };

const DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})$/;
const DATE_TIME_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;
const MINUTE_MILLIS = 60_000;
const DAY_MILLIS = 24 * 60 * MINUTE_MILLIS;

export function parseLocalFields(value: string): LocalFields | null {
  const trimmed = value.trim();
  const dateOnly = DATE_PATTERN.exec(trimmed);
  if (dateOnly !== null) {
    return {
      year: Number(dateOnly[1]),
      month: Number(dateOnly[2]),
      day: Number(dateOnly[3]),
      hour: 0,
      minute: 0,
      second: 0,
    };
  }
  const dateTime = DATE_TIME_PATTERN.exec(trimmed);
  if (dateTime === null) return null;
  return {
    year: Number(dateTime[1]),
    month: Number(dateTime[2]),
    day: Number(dateTime[3]),
    hour: Number(dateTime[4]),
    minute: Number(dateTime[5]),
    second: Number(dateTime[6]),
  };
}

export function fieldsAsUtc(fields: LocalFields): number {
  return Date.UTC(
    fields.year,
    fields.month - 1,
    fields.day,
    fields.hour,
    fields.minute,
    fields.second,
  );
}

/** Zone names come from senders, so only the most recent few are remembered. */
const MAX_REMEMBERED_ZONES = 64;
const namedZones = new Map<string, DateTime.TimeZone | null>();

/** The name the system's zone data gives a spelling such as `europe/berlin`, or null. */
function canonicalZoneName(name: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** A zone by name. Effect keeps every name it is given, so it is only given canonical ones. */
function namedZone(name: string): DateTime.TimeZone | null {
  const cached = namedZones.get(name);
  if (cached !== undefined) return cached;
  const canonical = canonicalZoneName(name);
  const zone = canonical === null ? null : Option.getOrNull(DateTime.zoneMakeNamed(canonical));
  if (namedZones.size >= MAX_REMEMBERED_ZONES) {
    const oldest = namedZones.keys().next();
    if (oldest.done !== true) namedZones.delete(oldest.value);
  }
  namedZones.set(name, zone);
  return zone;
}

/** The instant a wall-clock time names in a zone, or null when the zone cannot place it. */
function instantInZone(fields: LocalFields, zone: DateTime.TimeZone): number | null {
  const zoned = DateTime.makeZoned(
    { ...fields, millisecond: 0 },
    { timeZone: zone, adjustForTimeZone: true },
  );
  return Option.isSome(zoned) ? DateTime.toEpochMillis(zoned.value) : null;
}

/** `+0200`, `-0430` or `+020000` as milliseconds east of UTC. */
function parseUtcOffset(value: string): number | null {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (match === null) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const minutes = Number(match[2]) * 60 + Number(match[3]) + Number(match[4] ?? 0) / 60;
  return sign * minutes * MINUTE_MILLIS;
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Sunday is 0. The first of January 1970 was a Thursday. */
function weekdayOf(year: number, month: number, day: number): number {
  const daysSinceEpoch = Math.floor(Date.UTC(year, month - 1, day) / DAY_MILLIS);
  return (((daysSinceEpoch + 4) % 7) + 7) % 7;
}

function daysIn(year: number, month: number): number {
  return Math.round((Date.UTC(year, month, 1) - Date.UTC(year, month - 1, 1)) / DAY_MILLIS);
}

/** A weekday every month has, such as `2SU` or `-1SU`; a fifth one is missing from some. */
const NTH_WEEKDAY_PATTERN = /^([+-]?[1-4])(SU|MO|TU|WE|TH|FR|SA)$/;

/** The day of `month` in `year` named by `BYDAY` such as `-1SU` (last Sunday) or `2MO`. */
function nthWeekdayOfMonth(year: number, month: number, byDay: string): number | null {
  const match = NTH_WEEKDAY_PATTERN.exec(byDay);
  if (match === null) return null;
  const ordinal = Number(match[1]);
  const weekday = WEEKDAYS.indexOf(match[2] ?? "");
  const daysInMonth = daysIn(year, month);
  if (ordinal > 0) {
    const firstWeekday = weekdayOf(year, month, 1);
    const day = 1 + ((weekday - firstWeekday + 7) % 7) + (ordinal - 1) * 7;
    return day <= daysInMonth ? day : null;
  }
  const lastWeekday = weekdayOf(year, month, daysInMonth);
  const day = daysInMonth - ((lastWeekday - weekday + 7) % 7) + (ordinal + 1) * 7;
  return day >= 1 ? day : null;
}

export function ruleParts(value: string): ReadonlyMap<string, string> {
  const parts = new Map<string, string>();
  for (const piece of value.split(";")) {
    const equals = piece.indexOf("=");
    if (equals > 0) {
      parts.set(
        piece.slice(0, equals).trim().toUpperCase(),
        piece
          .slice(equals + 1)
          .trim()
          .toUpperCase(),
      );
    }
  }
  return parts;
}

/**
 * A time written in an observance as wall-clock millis before its change, which is how its
 * `DTSTART` and `RDATE` are written; a UTC time (`Z`) is moved there by `offsetFrom`.
 */
function observanceWallClock(value: string, offsetFrom: number): number | null {
  const fields = parseLocalFields(value);
  if (fields === null) return null;
  if (value.trim().endsWith("Z")) return fieldsAsUtc(fields) + offsetFrom;
  return fieldsAsUtc(fields);
}

const ZONE_RULE_PARTS = new Set(["FREQ", "INTERVAL", "BYMONTH", "BYDAY", "UNTIL", "COUNT", "WKST"]);

/**
 * The onsets of a yearly zone rule in the year before `year` and in `year`, or in the last two
 * years it ran when it stopped before then. Only a rule that falls in every year is followed, so
 * its `COUNT` is a number of years; null for any other rule.
 */
function yearlyOnsets(
  rule: string,
  start: LocalFields,
  offsetFrom: number,
  year: number,
): ReadonlyArray<number> | null {
  const parts = ruleParts(rule);
  if ([...parts.keys()].some((key) => !ZONE_RULE_PARTS.has(key))) return null;
  if (parts.get("FREQ") !== "YEARLY") return null;
  if ((parts.get("INTERVAL") ?? "1") !== "1") return null;
  const month = Number(parts.get("BYMONTH") ?? start.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const byDay = parts.get("BYDAY");
  if (byDay !== undefined && !NTH_WEEKDAY_PATTERN.test(byDay)) return null;
  if (byDay === undefined && start.day > 28) return null;
  const dayIn = (candidateYear: number) =>
    byDay === undefined ? start.day : nthWeekdayOfMonth(candidateYear, month, byDay);
  const untilValue = parts.get("UNTIL");
  const countValue = parts.get("COUNT");
  if (untilValue !== undefined && countValue !== undefined) return null;
  let until: number | null = null;
  let lastYear = year;
  if (untilValue !== undefined) {
    until = observanceWallClock(untilValue, offsetFrom);
    if (until === null) return null;
    lastYear = Math.min(year, DateTime.toPartsUtc(DateTime.makeUnsafe(until)).year);
  }
  if (countValue !== undefined) {
    const count = Number(countValue);
    if (!Number.isSafeInteger(count) || count < 1) return null;
    const startsTheRule = start.month === month && start.day === dayIn(start.year);
    if (!startsTheRule) return null;
    lastYear = Math.min(year, start.year + count - 1);
  }
  const onsets: Array<number> = [];
  for (const candidateYear of [lastYear - 1, lastYear]) {
    if (candidateYear < start.year) continue;
    const day = dayIn(candidateYear);
    if (day === null) continue;
    const onset = fieldsAsUtc({ ...start, year: candidateYear, month, day });
    if (until !== null && onset > until) continue;
    onsets.push(onset);
  }
  return onsets;
}

/**
 * Every onset of an observance (a STANDARD or DAYLIGHT block) that can be the latest before a
 * time in `year`: its start, its `RDATE`s and its yearly rule. Null when it cannot be read exactly.
 */
function observanceOnsets(
  observance: CalendarComponent,
  offsetFrom: number,
  year: number,
): ReadonlyArray<number> | null {
  const start = parseLocalFields(firstLine(observance, "DTSTART")?.value ?? "");
  if (start === null) return null;
  const onsets = [fieldsAsUtc(start)];
  for (const line of allLines(observance, "RDATE")) {
    if (line.params.get("VALUE")?.toUpperCase() === "PERIOD") return null;
    for (const value of line.value.split(",")) {
      const onset = observanceWallClock(value, offsetFrom);
      if (onset === null) return null;
      onsets.push(onset);
    }
  }
  const rules = allLines(observance, "RRULE");
  if (rules.length > 1) return null;
  const rule = rules[0];
  if (rule !== undefined) {
    const yearly = yearlyOnsets(rule.value, start, offsetFrom, year);
    if (yearly === null) return null;
    onsets.push(...yearly);
  }
  return onsets;
}

interface Transition {
  readonly onset: number;
  readonly offsetFrom: number;
  readonly offsetTo: number;
}

/**
 * The offset a VTIMEZONE gives a wall-clock time: that of the change which happened most recently.
 * A time skipped by a change forward, or before the first change, keeps the offset from before
 * it. Null when any part of the definition cannot be followed, so no time is guessed.
 */
function vtimezoneOffset(zone: CalendarComponent, fields: LocalFields): number | null {
  const wallClock = fieldsAsUtc(fields);
  const observances = zone.children.filter(
    (child) => child.name === "STANDARD" || child.name === "DAYLIGHT",
  );
  let latest: Transition | null = null;
  let earliest: Transition | null = null;
  for (const observance of observances) {
    const offsetFrom = parseUtcOffset(firstLine(observance, "TZOFFSETFROM")?.value ?? "");
    const offsetTo = parseUtcOffset(firstLine(observance, "TZOFFSETTO")?.value ?? "");
    if (offsetFrom === null || offsetTo === null) return null;
    const onsets = observanceOnsets(observance, offsetFrom, fields.year);
    if (onsets === null) return null;
    for (const onset of onsets) {
      const transition = { onset, offsetFrom, offsetTo };
      if (earliest === null || onset < earliest.onset) earliest = transition;
      if (onset > wallClock) continue;
      if (latest === null || onset > latest.onset) latest = transition;
    }
  }
  if (latest === null) return earliest === null ? null : earliest.offsetFrom;
  const skipped = latest.offsetTo - latest.offsetFrom;
  if (skipped > 0 && wallClock < latest.onset + skipped) return latest.offsetFrom;
  return latest.offsetTo;
}

/** An IANA name hidden in a TZID such as `/mozilla.org/20050126_1/Europe/Berlin`. */
function ianaCandidates(tzid: string): ReadonlyArray<string> {
  const trimmed = tzid.trim();
  const pieces = trimmed.split("/").filter((piece) => piece !== "");
  const candidates = [trimmed];
  if (pieces.length >= 2) candidates.push(pieces.slice(-2).join("/"));
  if (pieces.length >= 3) candidates.push(pieces.slice(-3).join("/"));
  return candidates;
}

/** Places a wall-clock time as an instant in UTC millis, or null when it cannot. */
type Placer = (fields: LocalFields) => number | null;

/** The zone named by a TZID: an IANA zone when the name is one, else the file's own VTIMEZONE. */
function resolveZone(tzid: string, calendar: ReadonlyArray<CalendarComponent>): Placer | null {
  for (const candidate of ianaCandidates(tzid)) {
    const zone = namedZone(candidate);
    if (zone !== null) return (fields) => instantInZone(fields, zone);
  }
  const definition = findComponents(calendar, "VTIMEZONE").find(
    (zone) => firstLine(zone, "TZID")?.value.trim() === tzid.trim(),
  );
  if (definition === undefined) return null;
  return (fields) => {
    const offset = vtimezoneOffset(definition, fields);
    return offset === null ? null : fieldsAsUtc(fields) - offset;
  };
}

/**
 * Reads a date or date-time property, honouring `VALUE=DATE`, a trailing `Z` and `TZID`. A floating
 * time is read in this Mac's zone, which is the owner's.
 */
export function readTime(
  line: ContentLine,
  calendar: ReadonlyArray<CalendarComponent>,
): TimeResult {
  const fields = parseLocalFields(line.value);
  if (fields === null) return { _tag: "failed", reason: `unreadable ${line.name}` };
  const isDate =
    line.params.get("VALUE")?.toUpperCase() === "DATE" || DATE_PATTERN.test(line.value.trim());
  if (isDate) return { _tag: "ok", time: { _tag: "date", fields } };
  const place = placerFor(line, calendar);
  if (typeof place === "string") return { _tag: "failed", reason: place };
  const utcMillis = place(fields);
  if (utcMillis === null) return { _tag: "failed", reason: `unplaceable ${line.name}` };
  return { _tag: "ok", time: { _tag: "instant", utcMillis, fields } };
}

/** How the times on a line are placed: in UTC, in its TZID's zone, or in this Mac's zone. */
function placerFor(line: ContentLine, calendar: ReadonlyArray<CalendarComponent>): Placer | string {
  if (line.value.trim().endsWith("Z")) return fieldsAsUtc;
  const tzid = line.params.get("TZID");
  if (tzid === undefined) {
    const local = DateTime.zoneMakeLocal();
    return (fields) => instantInZone(fields, local);
  }
  return resolveZone(tzid, calendar) ?? `unknown time zone ${tzid}`;
}

/** The instant `days` calendar days after `fields`, at the same wall-clock time in `line`'s zone. */
export function instantDaysLater(
  line: ContentLine,
  calendar: ReadonlyArray<CalendarComponent>,
  fields: LocalFields,
  days: number,
): number | null {
  const place = placerFor(line, calendar);
  if (typeof place === "string") return null;
  return place(shiftDays(fields, days));
}

/** A `DURATION`: whole days and weeks, which follow the calendar, then time that elapses. */
export interface CalendarDuration {
  readonly days: number;
  readonly millis: number;
}

/** `P1D`, `PT1H30M`, `-PT15M` or `P2W`. */
export function parseDuration(value: string): CalendarDuration | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim().toUpperCase(),
  );
  if (match === null) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const days = Number(match[2] ?? 0) * 7 + Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0);
  return { days: sign * days, millis: sign * seconds * 1000 };
}

export function isoDate(fields: LocalFields): string {
  const month = String(fields.month).padStart(2, "0");
  const day = String(fields.day).padStart(2, "0");
  return `${String(fields.year).padStart(4, "0")}-${month}-${day}`;
}

function shiftDays(fields: LocalFields, days: number): LocalFields {
  const moved = DateTime.toPartsUtc(DateTime.makeUnsafe(fieldsAsUtc(fields) + days * DAY_MILLIS));
  return { ...fields, year: moved.year, month: moved.month, day: moved.day };
}

export function addDays(fields: LocalFields, days: number): LocalFields {
  return { ...shiftDays(fields, days), hour: 0, minute: 0, second: 0 };
}

/** The wall-clock time on this Mac, which is the owner's, at an instant. */
export function localFieldsAt(utcMillis: number): LocalFields {
  const parts = DateTime.toParts(
    DateTime.makeZonedUnsafe(utcMillis, { timeZone: DateTime.zoneMakeLocal() }),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** A UTC ISO date-time for epoch milliseconds. */
export function isoInstant(utcMillis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(utcMillis));
}
