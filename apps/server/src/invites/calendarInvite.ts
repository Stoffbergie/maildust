import type {
  Account,
  AttachmentId,
  AttachmentMeta,
  CalendarInvite,
  InviteAttendee,
  InviteMethod,
  InvitePerson,
  InviteResponse,
  InviteStatus,
  MessageDetail,
} from "@mailbridge/contracts";

import {
  type CalendarComponent,
  type ContentLine,
  allLines,
  findComponents,
  firstLine,
  parseCalendarText,
  unescapeText,
} from "./icalendar.ts";
import {
  type CalendarDuration,
  type CalendarTime,
  type LocalFields,
  addDays,
  fieldsAsUtc,
  instantDaysLater,
  isoDate,
  isoInstant,
  parseDuration,
  parseLocalFields,
  readTime,
  ruleParts,
} from "./icalTime.ts";

/** A calendar part's bytes, as read from the message or from where Mail saved it. */
export interface CalendarPart {
  readonly id: AttachmentId;
  readonly bytes: Uint8Array;
}

export type InviteEvent = Omit<CalendarInvite, "attachmentId" | "attachmentIds">;

export type InviteReading =
  | { readonly _tag: "parsed"; readonly event: InviteEvent }
  | { readonly _tag: "failed"; readonly reason: string };

/** Larger than any real invite; a part this big is not read. */
export const MAX_CALENDAR_PART_BYTES = 512 * 1024;

const CALENDAR_TYPES = new Set([
  "text/calendar",
  "application/ics",
  "text/x-vcalendar",
  "application/x-ics",
]);

export function isCalendarPart(meta: AttachmentMeta): boolean {
  const essence = (meta.mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return CALENDAR_TYPES.has(essence) || /\.(ics|vcs)$/i.test(meta.fileName.trim());
}

const METHODS: Readonly<Record<string, InviteMethod>> = {
  REQUEST: "request",
  CANCEL: "cancel",
  REPLY: "reply",
  PUBLISH: "publish",
};

const STATUSES: Readonly<Record<string, InviteStatus>> = {
  CONFIRMED: "confirmed",
  TENTATIVE: "tentative",
  CANCELLED: "cancelled",
};

const RESPONSES: Readonly<Record<string, InviteResponse>> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
  DELEGATED: "delegated",
};

const NOT_PEOPLE = new Set(["ROOM", "RESOURCE"]);

/** More than any card shows; attendees past these are only counted. */
const MAX_LISTED_ATTENDEES = 100;

/** Parameter values escape with `^` (RFC 6868): `^n` a line break, `^'` a double quote. */
function unescapeParam(value: string): string {
  return value.replace(/\^([n'^])/g, (_match, escaped: string) => {
    if (escaped === "n") return "\n";
    if (escaped === "'") return '"';
    return "^";
  });
}

function textOf(component: CalendarComponent, name: string): string | null {
  const line = firstLine(component, name);
  if (line === undefined) return null;
  const text = unescapeText(line.value).trim();
  return text === "" ? null : text;
}

function personOf(line: ContentLine): InvitePerson {
  const rawAddress = line.value.trim().replace(/^mailto:/i, "");
  const address = rawAddress.includes("@") ? rawAddress : null;
  const rawName = line.params.get("CN");
  const name = rawName === undefined ? "" : unescapeParam(rawName).trim();
  return { name: name === "" ? null : name, address, isOwner: false };
}

function isSamePerson(person: InvitePerson, other: InvitePerson | null): boolean {
  if (other === null || person.address === null || other.address === null) return false;
  return person.address.toLowerCase() === other.address.toLowerCase();
}

function attendeeOf(line: ContentLine): InviteAttendee {
  const response = RESPONSES[line.params.get("PARTSTAT")?.toUpperCase() ?? ""] ?? "pending";
  return { ...personOf(line), response };
}

const DAY_NAMES: Readonly<Record<string, string>> = {
  MO: "Monday",
  TU: "Tuesday",
  WE: "Wednesday",
  TH: "Thursday",
  FR: "Friday",
  SA: "Saturday",
  SU: "Sunday",
};

const ORDINAL_WORDS: Readonly<Record<string, string>> = {
  "1": "first",
  "2": "second",
  "3": "third",
  "4": "fourth",
  "5": "fifth",
  "-1": "last",
};

const RULE_PARTS_IN_WORDS = new Set([
  "FREQ",
  "INTERVAL",
  "BYDAY",
  "BYMONTHDAY",
  "BYMONTH",
  "COUNT",
  "UNTIL",
  "WKST",
]);

const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR"];

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DAY_MILLIS = 24 * 60 * 60_000;

function listInWords(items: ReadonlyArray<string>): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function everyUnit(interval: number, unit: string): string {
  return interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;
}

function dayOfMonthInWords(value: string): string | null {
  if (value === "-1") return "the last day";
  if (!/^[1-9]\d?$/.test(value)) return null;
  const day = Number(value);
  if (day > 31) return null;
  let suffix = "th";
  if (day % 10 === 1 && day !== 11) suffix = "st";
  if (day % 10 === 2 && day !== 12) suffix = "nd";
  if (day % 10 === 3 && day !== 13) suffix = "rd";
  return `the ${day}${suffix}`;
}

/**
 * Plain weekday codes such as `MO,WE`, each once and in week order, so never more than seven;
 * null when any carries an ordinal or is not a weekday.
 */
function weekdayCodes(byDay: string): ReadonlyArray<string> | null {
  const codes = new Set(byDay.split(","));
  for (const code of codes) {
    if (!Object.hasOwn(DAY_NAMES, code)) return null;
  }
  return Object.keys(DAY_NAMES).filter((code) => codes.has(code));
}

function onDaysInWords(unit: string, codes: ReadonlyArray<string>): string {
  const isWeekdays =
    codes.length === WEEKDAY_CODES.length && WEEKDAY_CODES.every((code) => codes.includes(code));
  if (isWeekdays && unit === "Every week") return "Every weekday";
  return `${unit} on ${listInWords(codes.map((code) => DAY_NAMES[code] ?? ""))}`;
}

function dailyInWords(rule: RuleShape): string | null {
  const { interval, parts, weekdays } = rule;
  if (parts.has("BYMONTH") || parts.has("BYMONTHDAY")) return null;
  if (!parts.has("BYDAY")) return everyUnit(interval, "day");
  if (interval !== 1 || weekdays === null) return null;
  return onDaysInWords("Every week", weekdays);
}

function weeklyInWords(rule: RuleShape): string | null {
  const { interval, parts, weekdays: codes } = rule;
  if (parts.has("BYMONTH") || parts.has("BYMONTHDAY")) return null;
  const unit = everyUnit(interval, "week");
  if (!parts.has("BYDAY")) return unit;
  if (codes === null) return null;
  const weekStartMatters = interval > 1 && codes.length > 1;
  if (weekStartMatters && (parts.get("WKST") ?? "MO") !== "MO") return null;
  return onDaysInWords(unit, codes);
}

function monthlyInWords(interval: number, parts: ReadonlyMap<string, string>): string | null {
  if (parts.has("BYMONTH")) return null;
  const unit = everyUnit(interval, "month");
  const byDay = parts.get("BYDAY");
  const byMonthDay = parts.get("BYMONTHDAY");
  if (byDay !== undefined && byMonthDay !== undefined) return null;
  if (byDay !== undefined) {
    const match = /^([+-]?\d)(MO|TU|WE|TH|FR|SA|SU)$/.exec(byDay);
    const ordinal = ORDINAL_WORDS[match?.[1]?.replace("+", "") ?? ""];
    const dayName = DAY_NAMES[match?.[2] ?? ""];
    if (ordinal === undefined || dayName === undefined) return null;
    return `${unit} on the ${ordinal} ${dayName}`;
  }
  if (byMonthDay !== undefined) {
    const day = dayOfMonthInWords(byMonthDay);
    return day === null ? null : `${unit} on ${day}`;
  }
  return unit;
}

function yearlyInWords(interval: number, parts: ReadonlyMap<string, string>): string | null {
  if (parts.has("BYDAY") || parts.has("BYMONTH") || parts.has("BYMONTHDAY")) return null;
  return everyUnit(interval, "year");
}

function secondOfDay(fields: LocalFields): number {
  return fields.hour * 3600 + fields.minute * 60 + fields.second;
}

/** The event's first start and the line it was read from, which says the zone it repeats in. */
interface RepeatStart {
  readonly time: CalendarTime;
  readonly line: ContentLine;
  readonly calendar: ReadonlyArray<CalendarComponent>;
}

function dayNumber(fields: LocalFields): number {
  return Math.floor(fieldsAsUtc({ ...fields, hour: 0, minute: 0, second: 0 }) / DAY_MILLIS);
}

function dayInWords(fields: LocalFields, startYear: number): string {
  const dayAndMonth = `${fields.day} ${MONTH_NAMES[fields.month - 1]}`;
  if (fields.year === startYear) return dayAndMonth;
  return `${dayAndMonth} ${fields.year}`;
}

function isFloating(line: ContentLine): boolean {
  return line.params.get("TZID") === undefined && !line.value.trim().endsWith("Z");
}

/** A repeat rule's frequency, interval and parts, with its `BYDAY` weekdays read once. */
interface RuleShape {
  readonly frequency: string;
  readonly interval: number;
  readonly parts: ReadonlyMap<string, string>;
  /** Plain weekdays from `BYDAY`, null when it has none or names them with ordinals. */
  readonly weekdays: ReadonlyArray<string> | null;
}

/**
 * The last day, as a day number in the event's own zone, on which a rule's `UNTIL` still lets
 * the event start. Null when that day is not certain.
 */
function lastAllowedDay(value: string, start: RepeatStart): number | null {
  const until = parseLocalFields(value);
  if (until === null) return null;
  const untilIsDate = !value.includes("T");
  const first = start.time.fields;
  if (start.time._tag === "date") return untilIsDate ? dayNumber(until) : null;
  if (untilIsDate) return null;
  if (!value.endsWith("Z")) {
    if (!isFloating(start.line)) return null;
    const startsInTime = secondOfDay(until) >= secondOfDay(first);
    return startsInTime ? dayNumber(until) : dayNumber(until) - 1;
  }
  const untilMillis = fieldsAsUtc(until);
  const daysToUntil = dayNumber(until) - dayNumber(first);
  for (let extraDays = 1; extraDays >= -2; extraDays -= 1) {
    const days = daysToUntil + extraDays;
    const occurrence = instantDaysLater(start.line, start.calendar, first, days);
    if (occurrence === null) return null;
    if (occurrence <= untilMillis) return dayNumber(first) + days;
  }
  return null;
}

const WEEK_ORDER = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Sunday is `SU`. Day number 0, the first of January 1970, was a Thursday. */
function weekdayCodeOf(day: number): string {
  return WEEK_ORDER[(((day + 4) % 7) + 7) % 7] ?? "";
}

/** Which week a day falls in, counting weeks that begin on `weekStart`. */
function weekNumber(day: number, weekStart: string): number {
  return Math.floor((day + 4 - WEEK_ORDER.indexOf(weekStart)) / 7);
}

function daysInMonth(fields: LocalFields): number {
  const firstOfMonth = Date.UTC(fields.year, fields.month - 1, 1);
  const firstOfNext = Date.UTC(fields.year, fields.month, 1);
  return Math.round((firstOfNext - firstOfMonth) / DAY_MILLIS);
}

function onMonthDay(
  fields: LocalFields,
  day: number,
  first: LocalFields,
  parts: ReadonlyMap<string, string>,
): boolean {
  const byDay = parts.get("BYDAY");
  const byMonthDay = parts.get("BYMONTHDAY");
  const lastOfMonth = daysInMonth(fields);
  if (byDay !== undefined) {
    const match = /^([+-]?\d)(SU|MO|TU|WE|TH|FR|SA)$/.exec(byDay);
    if (match === null || match[2] !== weekdayCodeOf(day)) return false;
    const ordinal = Number(match[1]);
    if (ordinal > 0) return Math.ceil(fields.day / 7) === ordinal;
    return Math.ceil((lastOfMonth - fields.day + 1) / 7) === -ordinal;
  }
  if (byMonthDay === "-1") return fields.day === lastOfMonth;
  if (byMonthDay !== undefined) return fields.day === Number(byMonthDay);
  return fields.day === first.day;
}

/** Whether a rule said in words puts an occurrence on a day number. */
function occursOn(day: number, first: LocalFields, rule: RuleShape): boolean {
  const firstDay = dayNumber(first);
  if (day < firstDay) return false;
  const fields = addDays(first, day - firstDay);
  if (rule.frequency === "DAILY") {
    if ((day - firstDay) % rule.interval !== 0) return false;
    return rule.weekdays === null || rule.weekdays.includes(weekdayCodeOf(day));
  }
  if (rule.frequency === "WEEKLY") {
    const weekdays = rule.weekdays ?? [weekdayCodeOf(firstDay)];
    if (!weekdays.includes(weekdayCodeOf(day))) return false;
    const weekStart = rule.parts.get("WKST") ?? "MO";
    const weeks = weekNumber(day, weekStart) - weekNumber(firstDay, weekStart);
    return weeks % rule.interval === 0;
  }
  if (rule.frequency === "MONTHLY") {
    const months = (fields.year - first.year) * 12 + fields.month - first.month;
    return months % rule.interval === 0 && onMonthDay(fields, day, first, rule.parts);
  }
  if (rule.frequency === "YEARLY") {
    const years = fields.year - first.year;
    return years % rule.interval === 0 && fields.month === first.month && fields.day === first.day;
  }
  return false;
}

/**
 * The days between `fromDay` and `toDay` that an event's `EXDATE`s take out, as day numbers in its
 * own zone. One more than a day outside them cannot take out an occurrence inside, whatever its
 * zone, and is passed over. Those near enough are read only when written as the start is, in the
 * same zone and, for a time, at the same time of day, so a day stands for exactly one occurrence;
 * null otherwise.
 */
function excludedDays(
  lines: ReadonlyArray<ContentLine>,
  start: RepeatStart,
  fromDay: number,
  toDay: number,
): ReadonlySet<number> | null {
  const days = new Set<number>();
  const startZone = start.line.params.get("TZID")?.trim();
  const startIsUtc = start.line.value.trim().endsWith("Z");
  const startIsDate = start.time._tag === "date";
  for (const line of lines) {
    for (const rawValue of line.value.split(",")) {
      const value = rawValue.trim();
      const fields = parseLocalFields(value);
      if (fields === null) return null;
      const day = dayNumber(fields);
      if (day < fromDay - 1 || day > toDay + 1) continue;
      if (line.params.get("TZID")?.trim() !== startZone) return null;
      const isTime = value.includes("T");
      if (isTime === startIsDate) return null;
      if (value.endsWith("Z") !== startIsUtc) return null;
      if (isTime && secondOfDay(fields) !== secondOfDay(start.time.fields)) return null;
      days.add(day);
    }
  }
  return days;
}

/** How far back from `UNTIL` the last occurrence is looked for before giving up. */
const MAX_DAYS_TO_LAST_OCCURRENCE = 5 * 366;

/**
 * The date of a rule's last occurrence in the event's own zone, skipping excluded days: "12
 * March", with the year when it is not the year the event starts. Null when it is not certain.
 */
function untilInWords(
  value: string,
  start: RepeatStart | null,
  rule: RuleShape,
  exclusions: ReadonlyArray<ContentLine>,
): string | null {
  if (start === null) return null;
  const lastDay = lastAllowedDay(value, start);
  if (lastDay === null) return null;
  const first = start.time.fields;
  const firstDay = dayNumber(first);
  const earliest = Math.max(firstDay, lastDay - MAX_DAYS_TO_LAST_OCCURRENCE);
  const excluded = excludedDays(exclusions, start, earliest, lastDay);
  if (excluded === null) return null;
  for (let day = lastDay; day >= earliest; day -= 1) {
    if (excluded.has(day) || !occursOn(day, first, rule)) continue;
    return dayInWords(addDays(first, day - firstDay), first.year);
  }
  return null;
}

/**
 * How a rule ends: "" when it does not, ", 5 times", " until 12 March", or null when unclear. A
 * count is said only when no `EXDATE` takes occurrences out of it.
 */
function endInWords(
  rule: RuleShape,
  start: RepeatStart | null,
  exclusions: ReadonlyArray<ContentLine>,
): string | null {
  const count = rule.parts.get("COUNT");
  const until = rule.parts.get("UNTIL");
  if (count !== undefined && until !== undefined) return null;
  if (count !== undefined) {
    if (exclusions.length > 0 || !/^[1-9]\d{0,3}$/.test(count)) return null;
    return count === "1" ? ", once" : `, ${count} times`;
  }
  if (until !== undefined) {
    const day = untilInWords(until, start, rule, exclusions);
    return day === null ? null : ` until ${day}`;
  }
  return "";
}

/**
 * An event's `RRULE` in words when every part of it can be said plainly, such as "Every weekday"
 * or "Every week on Monday until 9 March", the date of the last time; otherwise just "Repeats",
 * as for an event that adds dates of its own with `RDATE`.
 */
export function repeatInWords(
  rule: string,
  event: CalendarComponent,
  start: RepeatStart | null,
): string | null {
  const parts = ruleParts(rule);
  const frequency = parts.get("FREQ");
  if (frequency === undefined) return null;
  if ([...parts.keys()].some((key) => !RULE_PARTS_IN_WORDS.has(key))) return "Repeats";
  const intervalValue = parts.get("INTERVAL") ?? "1";
  if (!/^[1-9]\d{0,2}$/.test(intervalValue)) return "Repeats";
  if (firstLine(event, "RDATE") !== undefined) return "Repeats";
  const interval = Number(intervalValue);
  const byDay = parts.get("BYDAY");
  const weekdays = byDay === undefined ? null : weekdayCodes(byDay);
  const shape: RuleShape = { frequency, interval, parts, weekdays };
  let words: string | null = null;
  if (frequency === "DAILY") words = dailyInWords(shape);
  if (frequency === "WEEKLY") words = weeklyInWords(shape);
  if (frequency === "MONTHLY") words = monthlyInWords(interval, parts);
  if (frequency === "YEARLY") words = yearlyInWords(interval, parts);
  if (words === null) return "Repeats";
  const end = endInWords(shape, start, allLines(event, "EXDATE"));
  if (end === null) return "Repeats";
  return words + end;
}

const MEETING_HOSTS: ReadonlyArray<RegExp> = [
  /(^|\.)teams\.microsoft\.com$/,
  /(^|\.)teams\.live\.com$/,
  /(^|\.)zoom\.us$/,
  /(^|\.)zoomgov\.com$/,
  /^meet\.google\.com$/,
  /(^|\.)webex\.com$/,
];

const URL_PATTERN = /https?:\/\/[^\s<>"'\\]+/gi;

/** Where a meeting link is most likely written, most reliable first. */
const MEETING_LINK_PROPERTIES = [
  "X-MICROSOFT-SKYPETEAMSMEETINGURL",
  "X-GOOGLE-CONFERENCE",
  "CONFERENCE",
  "URL",
  "LOCATION",
  "X-MICROSOFT-ONLINEMEETINGEXTERNALLINK",
  "DESCRIPTION",
];

function isMeetingLink(candidate: string): boolean {
  try {
    const url = new URL(candidate);
    return MEETING_HOSTS.some((host) => host.test(url.hostname.toLowerCase()));
  } catch {
    return false;
  }
}

const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", ")", "]", ">"]);

/** A link without the punctuation that ends the sentence around it. */
function withoutTrailingPunctuation(link: string): string {
  let end = link.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(link[end - 1] ?? "")) end -= 1;
  return link.slice(0, end);
}

function meetingLinkOf(event: CalendarComponent): string | null {
  for (const name of MEETING_LINK_PROPERTIES) {
    for (const line of allLines(event, name)) {
      for (const match of unescapeText(line.value).matchAll(URL_PATTERN)) {
        const candidate = withoutTrailingPunctuation(match[0]);
        if (isMeetingLink(candidate)) return candidate;
      }
    }
  }
  return null;
}

function isMidnight(fields: LocalFields): boolean {
  return fields.hour === 0 && fields.minute === 0 && fields.second === 0;
}

interface EventTimes {
  readonly start: string | null;
  readonly end: string | null;
  readonly allDay: boolean;
}

interface ReadTimes {
  readonly times: EventTimes;
  readonly start: RepeatStart | null;
}

/** Outlook marks some all-day events only with this flag, on midnight times in a zone. */
function flaggedAllDay(event: CalendarComponent): boolean {
  return firstLine(event, "X-MICROSOFT-CDO-ALLDAYEVENT")?.value.trim().toUpperCase() === "TRUE";
}

/** The end a `DURATION` gives: its days on the calendar in the start's zone, then its time. */
function endAfterDuration(
  startLine: ContentLine,
  calendar: ReadonlyArray<CalendarComponent>,
  start: { readonly utcMillis: number; readonly fields: LocalFields },
  duration: CalendarDuration,
): number | null {
  if (duration.days === 0) return start.utcMillis + duration.millis;
  const afterDays = instantDaysLater(startLine, calendar, start.fields, duration.days);
  return afterDays === null ? null : afterDays + duration.millis;
}

/** A cancellation or a reply names its event by UID, so it may leave the time out. */
function mayOmitStart(method: InviteMethod): boolean {
  return method === "cancel" || method === "reply";
}

function timesOf(
  event: CalendarComponent,
  calendar: ReadonlyArray<CalendarComponent>,
  method: InviteMethod,
): ReadTimes | string {
  const startLine = firstLine(event, "DTSTART");
  if (startLine === undefined) {
    if (!mayOmitStart(method)) return "no DTSTART";
    return { times: { start: null, end: null, allDay: false }, start: null };
  }
  const startRead = readTime(startLine, calendar);
  if (startRead._tag === "failed") return startRead.reason;
  const start = startRead.time;
  const endLine = firstLine(event, "DTEND");
  let end: CalendarTime | null = null;
  if (endLine !== undefined) {
    const endRead = readTime(endLine, calendar);
    if (endRead._tag === "failed") return endRead.reason;
    end = endRead.time;
  }
  const durationLine = firstLine(event, "DURATION");
  const duration = durationLine === undefined ? null : parseDuration(durationLine.value);
  const allDay =
    start._tag === "date" ||
    (flaggedAllDay(event) && isMidnight(start.fields) && (end === null || isMidnight(end.fields)));
  if (allDay) {
    let endFields: LocalFields | null = end === null ? null : end.fields;
    if (endFields === null && duration !== null) {
      const days = duration.days + Math.round(duration.millis / DAY_MILLIS);
      endFields = addDays(start.fields, Math.max(1, days));
    }
    const times = {
      start: isoDate(start.fields),
      end: endFields === null ? null : isoDate(endFields),
      allDay: true,
    };
    return { times, start: { time: start, line: startLine, calendar } };
  }
  if (start._tag !== "instant") return "unplaceable DTSTART";
  let endMillis: number | null = null;
  if (end !== null && end._tag === "instant") endMillis = end.utcMillis;
  if (end === null && duration !== null) {
    endMillis = endAfterDuration(startLine, calendar, start, duration);
  }
  if (endMillis !== null && endMillis < start.utcMillis) endMillis = null;
  const times = {
    start: isoInstant(start.utcMillis),
    end: endMillis === null ? null : isoInstant(endMillis),
    allDay: false,
  };
  return { times, start: { time: start, line: startLine, calendar } };
}

/** Exchange writes the answer into a reply's or cancellation's title; the card says it already. */
const ANSWER_PREFIX = /^(accepted|declined|tentative|canceled|cancelled)\s*:\s*/i;

function titleOf(event: CalendarComponent, method: InviteMethod): string {
  const title = textOf(event, "SUMMARY") ?? "";
  if (method !== "reply" && method !== "cancel") return title;
  return title.replace(ANSWER_PREFIX, "");
}

function readEvent(calendar: ReadonlyArray<CalendarComponent>): InviteReading {
  const vcalendar = findComponents(calendar, "VCALENDAR")[0];
  if (vcalendar === undefined) return { _tag: "failed", reason: "no VCALENDAR" };
  const event = findComponents([vcalendar], "VEVENT")[0];
  if (event === undefined) return { _tag: "failed", reason: "no VEVENT" };
  const methodName = firstLine(vcalendar, "METHOD")?.value.trim().toUpperCase() ?? "PUBLISH";
  const method = METHODS[methodName] ?? "other";
  const read = timesOf(event, calendar, method);
  if (typeof read === "string") return { _tag: "failed", reason: read };
  const statusName = firstLine(event, "STATUS")?.value.trim().toUpperCase() ?? "";
  const sequence = Number(firstLine(event, "SEQUENCE")?.value.trim() ?? "0");
  const organizerLine = firstLine(event, "ORGANIZER");
  const organizer = organizerLine === undefined ? null : personOf(organizerLine);
  const people = allLines(event, "ATTENDEE")
    .filter((line) => !NOT_PEOPLE.has(line.params.get("CUTYPE")?.toUpperCase() ?? ""))
    .map(attendeeOf);
  const rule = firstLine(event, "RRULE");
  return {
    _tag: "parsed",
    event: {
      method,
      status: STATUSES[statusName] ?? null,
      sequence: Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : 0,
      uid: firstLine(event, "UID")?.value.trim() ?? null,
      title: titleOf(event, method),
      ...read.times,
      location: textOf(event, "LOCATION"),
      meetingUrl: meetingLinkOf(event),
      organizer,
      attendees: people,
      moreAttendees: 0,
      repeat: rule === undefined ? null : repeatInWords(rule.value, event, read.start),
    },
  };
}

/** Reads the first event of a calendar file. Malformed input reads as failed, never throws. */
export function readInvite(text: string): InviteReading {
  try {
    return readEvent(parseCalendarText(text));
  } catch {
    return { _tag: "failed", reason: "unreadable calendar" };
  }
}

const decoder = new TextDecoder("utf-8");

/** The bytes with each CRLF made LF, so a part re-encoded with other line endings is a copy. */
function withLineFeeds(bytes: Uint8Array): Uint8Array {
  const result = new Uint8Array(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const isCarriageReturnBeforeLineFeed = bytes[index] === 13 && bytes[index + 1] === 10;
    if (isCarriageReturnBeforeLineFeed) continue;
    result[length] = bytes[index] ?? 0;
    length += 1;
  }
  return result.subarray(0, length);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * The invite a message's calendar parts carry: the first part that reads cleanly, and every part
 * with the same bytes once CRLF is read as LF, so the card can stand in for those. Null when none
 * reads.
 */
export function inviteFromParts(parts: ReadonlyArray<CalendarPart>): CalendarInvite | null {
  for (const part of parts) {
    const reading = readInvite(decoder.decode(part.bytes));
    if (reading._tag !== "parsed") continue;
    const plainBytes = withLineFeeds(part.bytes);
    const copies = parts.filter((other) => sameBytes(withLineFeeds(other.bytes), plainBytes));
    return {
      attachmentId: part.id,
      attachmentIds: copies.map((copy) => copy.id),
      ...reading.event,
    };
  }
  return null;
}

/**
 * At most a hundred attendees, the owner's own entries kept among them, and how many others
 * besides the organiser are left out.
 */
function listedAttendees(
  attendees: ReadonlyArray<InviteAttendee>,
  organizer: InvitePerson | null,
): { readonly attendees: ReadonlyArray<InviteAttendee>; readonly moreAttendees: number } {
  if (attendees.length <= MAX_LISTED_ATTENDEES) return { attendees, moreAttendees: 0 };
  const owners = attendees.filter((attendee) => attendee.isOwner).length;
  const ownerRoom = Math.min(owners, MAX_LISTED_ATTENDEES);
  const otherRoom = MAX_LISTED_ATTENDEES - ownerRoom;
  const listed: Array<InviteAttendee> = [];
  let ownersListed = 0;
  let othersListed = 0;
  let moreAttendees = 0;
  for (const attendee of attendees) {
    if (attendee.isOwner && ownersListed < ownerRoom) {
      listed.push(attendee);
      ownersListed += 1;
      continue;
    }
    if (!attendee.isOwner && othersListed < otherRoom) {
      listed.push(attendee);
      othersListed += 1;
      continue;
    }
    if (!isSamePerson(attendee, organizer)) moreAttendees += 1;
  }
  return { attendees: listed, moreAttendees };
}

function markOwner<A extends InvitePerson>(person: A, own: ReadonlySet<string>): A {
  const address = person.address?.trim().toLowerCase();
  if (address === undefined || !own.has(address)) return person;
  return { ...person, isOwner: true };
}

/**
 * The detail with the owner's own addresses marked among its invite's organiser and attendees,
 * then the attendees cut to a hundred with the owner kept.
 */
export function withOwnInvitees(
  detail: MessageDetail,
  accounts: ReadonlyArray<Account>,
): MessageDetail {
  const invite = detail.invite;
  if (invite === undefined) return detail;
  const own = new Set(
    accounts.flatMap((account) =>
      account.identities.map((identity) => identity.address.trim().toLowerCase()),
    ),
  );
  const organizer = invite.organizer === null ? null : markOwner(invite.organizer, own);
  const attendees = invite.attendees.map((attendee) => markOwner(attendee, own));
  const listed = listedAttendees(attendees, organizer);
  return {
    ...detail,
    invite: {
      ...invite,
      organizer,
      attendees: listed.attendees,
      moreAttendees: invite.moreAttendees + listed.moreAttendees,
    },
  };
}
