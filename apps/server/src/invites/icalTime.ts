import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import {
  type CalendarComponent,
  type ContentLine,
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

function fieldsAsUtc(fields: LocalFields): number {
  return Date.UTC(
    fields.year,
    fields.month - 1,
    fields.day,
    fields.hour,
    fields.minute,
    fields.second,
  );
}

const namedZones = new Map<string, DateTime.TimeZone | null>();

function namedZone(name: string): DateTime.TimeZone | null {
  const cached = namedZones.get(name);
  if (cached !== undefined) return cached;
  const zone = Option.getOrNull(DateTime.zoneMakeNamed(name));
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

/** The day of `month` in `year` named by `BYDAY` such as `-1SU` (last Sunday) or `2MO`. */
function nthWeekdayOfMonth(year: number, month: number, byDay: string): number | null {
  const match = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay.trim().toUpperCase());
  if (match === null) return null;
  const ordinal = match[1] === undefined ? 1 : Number(match[1]);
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

function ruleParts(value: string): ReadonlyMap<string, string> {
  const parts = new Map<string, string>();
  for (const piece of value.split(";")) {
    const equals = piece.indexOf("=");
    if (equals > 0) {
      parts.set(piece.slice(0, equals).trim().toUpperCase(), piece.slice(equals + 1).trim());
    }
  }
  return parts;
}

/** When an observance (a STANDARD or DAYLIGHT block) starts in `year`, as wall-clock millis. */
function onsetInYear(observance: CalendarComponent, year: number): number | null {
  const start = parseLocalFields(firstLine(observance, "DTSTART")?.value ?? "");
  if (start === null) return null;
  const rule = firstLine(observance, "RRULE");
  if (rule === undefined) return start.year === year ? fieldsAsUtc(start) : null;
  if (year < start.year) return null;
  const parts = ruleParts(rule.value);
  if (parts.get("FREQ") !== "YEARLY") return null;
  const month = Number(parts.get("BYMONTH") ?? start.month);
  const byDay = parts.get("BYDAY");
  const day = byDay === undefined ? start.day : nthWeekdayOfMonth(year, month, byDay);
  if (day === null) return null;
  return fieldsAsUtc({ ...start, year, month, day });
}

/** The onset of an observance with no rule: its own start, in whatever year that was. */
function singleOnset(observance: CalendarComponent): number | null {
  if (firstLine(observance, "RRULE") !== undefined) return null;
  const start = parseLocalFields(firstLine(observance, "DTSTART")?.value ?? "");
  return start === null ? null : fieldsAsUtc(start);
}

/** The offset a VTIMEZONE gives a wall-clock time: the observance that began most recently. */
function vtimezoneOffset(zone: CalendarComponent, fields: LocalFields): number | null {
  const wallClock = fieldsAsUtc(fields);
  const observances = zone.children.filter(
    (child) => child.name === "STANDARD" || child.name === "DAYLIGHT",
  );
  let best: { readonly onset: number; readonly offset: number } | null = null;
  let fallback: number | null = null;
  for (const observance of observances) {
    const offset = parseUtcOffset(firstLine(observance, "TZOFFSETTO")?.value ?? "");
    if (offset === null) continue;
    if (fallback === null || observance.name === "STANDARD") fallback = offset;
    const onsets = [
      onsetInYear(observance, fields.year - 1),
      onsetInYear(observance, fields.year),
      singleOnset(observance),
    ];
    for (const onset of onsets) {
      if (onset === null || onset > wallClock) continue;
      if (best === null || onset > best.onset) best = { onset, offset };
    }
  }
  return best?.offset ?? fallback;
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

/** The zone named by a TZID: an IANA zone when the name is one, else the file's own VTIMEZONE. */
function resolveZone(
  tzid: string,
  calendar: ReadonlyArray<CalendarComponent>,
): ((fields: LocalFields) => number | null) | null {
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
  if (line.value.trim().endsWith("Z")) {
    return { _tag: "ok", time: { _tag: "instant", utcMillis: fieldsAsUtc(fields), fields } };
  }
  const tzid = line.params.get("TZID");
  let utcMillis: number | null;
  if (tzid === undefined) {
    utcMillis = instantInZone(fields, DateTime.zoneMakeLocal());
  } else {
    const zone = resolveZone(tzid, calendar);
    if (zone === null) return { _tag: "failed", reason: `unknown time zone ${tzid}` };
    utcMillis = zone(fields);
  }
  if (utcMillis === null) return { _tag: "failed", reason: `unplaceable ${line.name}` };
  return { _tag: "ok", time: { _tag: "instant", utcMillis, fields } };
}

/** `P1D`, `PT1H30M`, `-PT15M` or `P2W` in milliseconds. */
export function parseDuration(value: string): number | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim().toUpperCase(),
  );
  if (match === null) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const days = Number(match[2] ?? 0) * 7 + Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0);
  return sign * (days * DAY_MILLIS + seconds * 1000);
}

export function isoDate(fields: LocalFields): string {
  const month = String(fields.month).padStart(2, "0");
  const day = String(fields.day).padStart(2, "0");
  return `${String(fields.year).padStart(4, "0")}-${month}-${day}`;
}

export function addDays(fields: LocalFields, days: number): LocalFields {
  const moved = DateTime.toPartsUtc(DateTime.makeUnsafe(fieldsAsUtc(fields) + days * DAY_MILLIS));
  return { year: moved.year, month: moved.month, day: moved.day, hour: 0, minute: 0, second: 0 };
}

/** A UTC ISO date-time for epoch milliseconds. */
export function isoInstant(utcMillis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(utcMillis));
}
