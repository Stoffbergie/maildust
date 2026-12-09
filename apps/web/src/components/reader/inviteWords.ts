import type { CalendarInvite, InviteAttendee, InvitePerson } from "@maildust/contracts";

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const DAY_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

const MINUTE_MILLIS = 60_000;
const DAY_MILLIS = 24 * 60 * MINUTE_MILLIS;

function dayInWords(date: Date, now: Date): string {
  if (date.getFullYear() === now.getFullYear()) return DAY_FORMAT.format(date);
  return DAY_YEAR_FORMAT.format(date);
}

function sameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** A plain `YYYY-MM-DD` as that calendar day in the owner's zone. */
function localDate(isoDate: string): Date {
  const [year = 0, month = 1, day = 1] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function plural(count: number, word: string): string {
  return `${count.toLocaleString()} ${count === 1 ? word : `${word}s`}`;
}

function people(count: number): string {
  return count === 1 ? "1 person" : `${count.toLocaleString()} people`;
}

/** "45 min", "2 hours", "1 hour 30 min". */
export function durationInWords(millis: number): string {
  const minutes = Math.round(millis / MINUTE_MILLIS);
  if (minutes <= 0) return "";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return plural(hours, "hour");
  return `${plural(hours, "hour")} ${rest} min`;
}

function allDayInWords(startDate: string, endDate: string | null, now: Date): string {
  const first = localDate(startDate);
  const endExclusive = endDate === null ? null : localDate(endDate);
  const days =
    endExclusive === null
      ? 1
      : Math.max(1, Math.round((endExclusive.getTime() - first.getTime()) / DAY_MILLIS));
  if (days === 1) return `${dayInWords(first, now)} · All day`;
  const last = new Date(first.getFullYear(), first.getMonth(), first.getDate() + days - 1);
  return `${dayInWords(first, now)} – ${dayInWords(last, now)} · ${plural(days, "day")}`;
}

/**
 * When the event is, in the owner's local time with the day spelled out: "Thursday, 10 December,
 * 10:00 – 11:30 · 1 hour 30 min", or the day and "All day".
 */
export function whenInWords(invite: CalendarInvite, now: Date = new Date()): string | null {
  if (invite.start === null) return null;
  if (invite.allDay) return allDayInWords(invite.start, invite.end, now);
  const start = new Date(invite.start);
  const startWords = `${dayInWords(start, now)}, ${TIME_FORMAT.format(start)}`;
  if (invite.end === null) return startWords;
  const end = new Date(invite.end);
  const lastMoment = new Date(Math.max(start.getTime(), end.getTime() - 1));
  if (!sameLocalDay(start, lastMoment)) {
    return `${startWords} – ${dayInWords(end, now)}, ${TIME_FORMAT.format(end)}`;
  }
  const duration = durationInWords(end.getTime() - start.getTime());
  if (duration === "") return `${startWords} – ${TIME_FORMAT.format(end)}`;
  return `${startWords} – ${TIME_FORMAT.format(end)} · ${duration}`;
}

function personName(person: InvitePerson): string {
  if (person.isOwner) return "You";
  if (person.name !== null) return person.name;
  return person.address ?? "Someone";
}

function sameAddress(left: InvitePerson, right: InvitePerson): boolean {
  if (left.address === null || right.address === null) return false;
  return left.address.toLowerCase() === right.address.toLowerCase();
}

/**
 * "Priya Natarajan invited you and 3 others", "Christine Chang invited Team Cloud", "You invited 4
 * people", "12 people invited".
 */
export function invitedInWords(invite: CalendarInvite): string | null {
  const organizer = invite.organizer;
  const invitees = invite.attendees.filter(
    (attendee) => organizer === null || !sameAddress(attendee, organizer),
  );
  const inviteeCount = invitees.length + invite.moreAttendees;
  const includesOwner = invitees.some((attendee) => attendee.isOwner);
  const others = inviteeCount - (includesOwner ? 1 : 0);
  if (organizer === null) {
    if (inviteeCount === 0) return null;
    return `${people(inviteeCount)} invited`;
  }
  const inviter = personName(organizer);
  if (includesOwner && others === 0) return `${inviter} invited you`;
  if (includesOwner) return `${inviter} invited you and ${plural(others, "other")}`;
  if (inviteeCount === 0) return `From ${inviter}`;
  const onlyInvitee = invitees[0];
  if (inviteeCount === 1 && onlyInvitee !== undefined) {
    return `${inviter} invited ${personName(onlyInvitee)}`;
  }
  return `${inviter} invited ${people(inviteeCount)}`;
}

const RESPONSE_WORDS: Readonly<Record<InviteAttendee["response"], string>> = {
  accepted: "accepted",
  declined: "declined",
  tentative: "said maybe",
  delegated: "passed it on",
  pending: "replied",
};

/** A reply as a sentence: "Hannah Okafor accepted". */
export function replyInWords(invite: CalendarInvite, fallbackName: string): string {
  const answering = invite.attendees.find((attendee) => attendee.response !== "pending");
  const attendee = answering ?? invite.attendees[0];
  if (attendee === undefined) return `${fallbackName} replied`;
  return `${personName(attendee)} ${RESPONSE_WORDS[attendee.response]}`;
}

/** "Grace Liu cancelled this event", or plainly "This event was cancelled". */
export function cancelledInWords(invite: CalendarInvite): string {
  if (invite.organizer === null) return "This event was cancelled";
  return `${personName(invite.organizer)} cancelled this event`;
}

export function isCancelled(invite: CalendarInvite): boolean {
  return invite.method === "cancel" || invite.status === "cancelled";
}

const MEETING_SERVICES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|\.)teams\.(microsoft|live)\.com$/, "Microsoft Teams"],
  [/(^|\.)zoom(gov)?\.(us|com)$/, "Zoom"],
  [/^meet\.google\.com$/, "Google Meet"],
  [/(^|\.)webex\.com$/, "Webex"],
];

/** What a meeting link is called: the location when it names it, else its service. */
export function meetingLabel(invite: CalendarInvite, url: string): string {
  const location = invite.location;
  if (location !== null && !/^https?:\/\//i.test(location)) return location;
  try {
    const host = new URL(url).hostname.toLowerCase();
    const service = MEETING_SERVICES.find(([pattern]) => pattern.test(host));
    if (service !== undefined) return `${service[1]} meeting`;
    return host;
  } catch {
    return "Join the meeting";
  }
}

/** In characters, not UTF-16 units, so no letter is cut in half. */
const MAX_FILE_NAME_LENGTH = 60;

/**
 * A safe name for the invite's calendar file, from its title in letters, digits, spaces and dashes:
 * "Design sync.ics", or "invite.ics" when nothing is left.
 */
export function inviteFileName(invite: CalendarInvite): string {
  const cleaned = invite.title
    .replace(/[^\p{L}\p{N} -]+/gu, " ")
    .replace(/ +/g, " ")
    .trim();
  const base = Array.from(cleaned).slice(0, MAX_FILE_NAME_LENGTH).join("").trim();
  return `${base === "" ? "invite" : base}.ics`;
}
