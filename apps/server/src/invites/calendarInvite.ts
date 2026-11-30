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
  type CalendarTime,
  type LocalFields,
  addDays,
  isoDate,
  isoInstant,
  parseDuration,
  readTime,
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

function listInWords(items: ReadonlyArray<string>): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function everyUnit(interval: number, unit: string): string {
  return interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;
}

function dayOfMonthInWords(value: string): string | null {
  const day = Number(value);
  if (!Number.isInteger(day)) return null;
  if (day === -1) return "the last day";
  if (day < 1 || day > 31) return null;
  const tens = day % 100;
  const units = day % 10;
  let suffix = "th";
  if (units === 1 && tens !== 11) suffix = "st";
  if (units === 2 && tens !== 12) suffix = "nd";
  if (units === 3 && tens !== 13) suffix = "rd";
  return `the ${day}${suffix}`;
}

function monthlyInWords(unit: string, parts: ReadonlyMap<string, string>): string {
  const byDay = parts.get("BYDAY");
  const byMonthDay = parts.get("BYMONTHDAY");
  if (byDay !== undefined && !byDay.includes(",")) {
    const match = /^([+-]?\d)(MO|TU|WE|TH|FR|SA|SU)$/.exec(byDay);
    const ordinal = ORDINAL_WORDS[match?.[1]?.replace("+", "") ?? ""];
    const dayName = DAY_NAMES[match?.[2] ?? ""];
    if (ordinal !== undefined && dayName !== undefined)
      return `${unit} on the ${ordinal} ${dayName}`;
  }
  if (byMonthDay !== undefined && !byMonthDay.includes(",")) {
    const day = dayOfMonthInWords(byMonthDay);
    if (day !== null) return `${unit} on ${day}`;
  }
  return unit;
}

function weeklyInWords(interval: number, parts: ReadonlyMap<string, string>): string {
  const unit = everyUnit(interval, "week");
  const codes = (parts.get("BYDAY") ?? "").split(",").filter((code) => code !== "");
  const names = codes.map((code) => DAY_NAMES[code]);
  if (codes.length === 0 || names.some((name) => name === undefined)) return unit;
  const weekdays = ["MO", "TU", "WE", "TH", "FR"];
  const isWeekdays = codes.length === 5 && weekdays.every((code) => codes.includes(code));
  if (isWeekdays && interval === 1) return "Every weekday";
  const ordered = Object.keys(DAY_NAMES).filter((code) => codes.includes(code));
  return `${unit} on ${listInWords(ordered.map((code) => DAY_NAMES[code] ?? ""))}`;
}

/** A simple `RRULE` in words, "Repeats" for one too intricate to say briefly. */
export function repeatInWords(rule: string): string | null {
  const parts = new Map<string, string>();
  for (const piece of rule.split(";")) {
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
  const frequency = parts.get("FREQ");
  if (frequency === undefined) return null;
  if ([...parts.keys()].some((key) => !RULE_PARTS_IN_WORDS.has(key))) return "Repeats";
  const parsedInterval = Number(parts.get("INTERVAL") ?? "1");
  const interval = Number.isInteger(parsedInterval) && parsedInterval > 0 ? parsedInterval : 1;
  let words: string;
  switch (frequency) {
    case "DAILY":
      words = everyUnit(interval, "day");
      break;
    case "WEEKLY":
      words = weeklyInWords(interval, parts);
      break;
    case "MONTHLY":
      words = monthlyInWords(everyUnit(interval, "month"), parts);
      break;
    case "YEARLY":
      words = everyUnit(interval, "year");
      break;
    default:
      return "Repeats";
  }
  const count = Number(parts.get("COUNT"));
  if (Number.isInteger(count) && count > 0) words += `, ${count} times`;
  return words;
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
  readonly start: string;
  readonly end: string | null;
  readonly allDay: boolean;
}

/** Outlook marks some all-day events only with this flag, on midnight times in a zone. */
function flaggedAllDay(event: CalendarComponent): boolean {
  return firstLine(event, "X-MICROSOFT-CDO-ALLDAYEVENT")?.value.trim().toUpperCase() === "TRUE";
}

function timesOf(
  event: CalendarComponent,
  calendar: ReadonlyArray<CalendarComponent>,
): EventTimes | string {
  const startLine = firstLine(event, "DTSTART");
  if (startLine === undefined) return "no DTSTART";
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
      endFields = addDays(start.fields, Math.max(1, Math.round(duration / 86_400_000)));
    }
    return {
      start: isoDate(start.fields),
      end: endFields === null ? null : isoDate(endFields),
      allDay: true,
    };
  }
  const startMillis = start._tag === "instant" ? start.utcMillis : 0;
  let endMillis: number | null = null;
  if (end !== null && end._tag === "instant") endMillis = end.utcMillis;
  if (end === null && duration !== null) endMillis = startMillis + duration;
  if (endMillis !== null && endMillis < startMillis) endMillis = null;
  return {
    start: isoInstant(startMillis),
    end: endMillis === null ? null : isoInstant(endMillis),
    allDay: false,
  };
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
  const times = timesOf(event, calendar);
  if (typeof times === "string") return { _tag: "failed", reason: times };
  const methodName = firstLine(vcalendar, "METHOD")?.value.trim().toUpperCase() ?? "PUBLISH";
  const statusName = firstLine(event, "STATUS")?.value.trim().toUpperCase() ?? "";
  const sequence = Number(firstLine(event, "SEQUENCE")?.value.trim() ?? "0");
  const organizerLine = firstLine(event, "ORGANIZER");
  const attendees = allLines(event, "ATTENDEE")
    .filter((line) => !NOT_PEOPLE.has(line.params.get("CUTYPE")?.toUpperCase() ?? ""))
    .map(attendeeOf);
  const rule = firstLine(event, "RRULE");
  const method = METHODS[methodName] ?? "other";
  return {
    _tag: "parsed",
    event: {
      method,
      status: STATUSES[statusName] ?? null,
      sequence: Number.isInteger(sequence) && sequence >= 0 ? sequence : 0,
      uid: firstLine(event, "UID")?.value.trim() ?? null,
      title: titleOf(event, method),
      ...times,
      location: textOf(event, "LOCATION"),
      meetingUrl: meetingLinkOf(event),
      organizer: organizerLine === undefined ? null : personOf(organizerLine),
      attendees,
      repeat: rule === undefined ? null : repeatInWords(rule.value),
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

/** The text with its line endings made alike, so a part re-encoded on its way is still a copy. */
function withPlainLineEnds(text: string): string {
  return text.replace(/\r\n?/g, "\n").trimEnd();
}

/**
 * The invite a message's calendar parts carry: the first part that reads cleanly, and every part
 * holding the same text, differing at most in line endings, so the card can stand in for those.
 * Null when none reads.
 */
export function inviteFromParts(parts: ReadonlyArray<CalendarPart>): CalendarInvite | null {
  const texts = parts.map((part) => ({ id: part.id, text: decoder.decode(part.bytes) }));
  for (const part of texts) {
    const reading = readInvite(part.text);
    if (reading._tag !== "parsed") continue;
    const plainText = withPlainLineEnds(part.text);
    const copies = texts.filter((other) => withPlainLineEnds(other.text) === plainText);
    return {
      attachmentId: part.id,
      attachmentIds: copies.map((copy) => copy.id),
      ...reading.event,
    };
  }
  return null;
}

function markOwner<A extends InvitePerson>(person: A, own: ReadonlySet<string>): A {
  const address = person.address?.trim().toLowerCase();
  if (address === undefined || !own.has(address)) return person;
  return { ...person, isOwner: true };
}

/** The detail with the owner's own addresses marked among its invite's organiser and attendees. */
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
  return {
    ...detail,
    invite: {
      ...invite,
      organizer: invite.organizer === null ? null : markOwner(invite.organizer, own),
      attendees: invite.attendees.map((attendee) => markOwner(attendee, own)),
    },
  };
}
