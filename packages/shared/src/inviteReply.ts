import type { CalendarInvite } from "@maildust/contracts";
import * as DateTime from "effect/DateTime";

export type InviteRsvpAnswer = "accepted" | "tentative" | "declined";

const PARTSTAT: Readonly<Record<InviteRsvpAnswer, string>> = {
  accepted: "ACCEPTED",
  tentative: "TENTATIVE",
  declined: "DECLINED",
};

const SUBJECT_PREFIX: Readonly<Record<InviteRsvpAnswer, string>> = {
  accepted: "Accepted",
  tentative: "Tentative",
  declined: "Declined",
};

function escapeIcsText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll("\n", "\\n")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;");
}

function escapeIcsParam(value: string): string {
  const cleaned = value.replaceAll('"', "'").replaceAll("\r", " ").replaceAll("\n", " ").trim();
  if (/[;:,]/.test(cleaned)) return `"${cleaned}"`;
  return cleaned;
}

function utcStamp(millis: number): string {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(millis));
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${parts.year}${pad(parts.month)}${pad(parts.day)}` +
    `T${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}Z`
  );
}

function formatIcsTime(value: string, allDay: boolean): string | null {
  if (allDay) {
    const digits = value.replaceAll("-", "");
    return /^\d{8}$/.test(digits) ? `VALUE=DATE:${digits}` : null;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return utcStamp(parsed);
}

function timeLine(name: "DTSTART" | "DTEND", value: string | null, allDay: boolean): string | null {
  if (value === null) return null;
  const formatted = formatIcsTime(value, allDay);
  if (formatted === null) return null;
  return allDay ? `${name};${formatted}` : `${name}:${formatted}`;
}

/** Subject line for an inline calendar RSVP reply email. */
export function rsvpSubject(answer: InviteRsvpAnswer, title: string): string {
  const cleanTitle = title.trim() === "" ? "Invitation" : title.trim();
  return `${SUBJECT_PREFIX[answer]}: ${cleanTitle}`;
}

/** Short plain-text body paired with the `text/calendar; method=REPLY` part. */
export function rsvpBody(answer: InviteRsvpAnswer, title: string): string {
  const cleanTitle = title.trim() === "" ? "this event" : title.trim();
  if (answer === "accepted") return `I accepted ${cleanTitle}.`;
  if (answer === "tentative") return `I tentatively accepted ${cleanTitle}.`;
  return `I declined ${cleanTitle}.`;
}

const ICS_LINE_OCTETS = 75;
const utf8Encoder = new TextEncoder();

function foldIcsLine(line: string): string {
  if (utf8Encoder.encode(line).length <= ICS_LINE_OCTETS) return line;
  const parts: Array<string> = [];
  let current = "";
  let octets = 0;
  let limit = ICS_LINE_OCTETS;
  for (const char of line) {
    const size = utf8Encoder.encode(char).length;
    if (octets + size > limit && current !== "") {
      parts.push(current);
      current = char;
      octets = size;
      limit = ICS_LINE_OCTETS - 1;
    } else {
      current += char;
      octets += size;
    }
  }
  if (current !== "") parts.push(current);
  return parts.join("\r\n ");
}

/**
 * Builds a valid RFC 5546 `METHOD:REPLY` iCalendar document for responding to a calendar invite
 * directly from Maildust. Returns null when the invite lacks a UID or organizer address, or
 * targets a single occurrence (`RECURRENCE-ID`) of a recurring series.
 */
export function buildInviteReplyIcs(options: {
  readonly invite: CalendarInvite;
  readonly responder: { readonly name: string | null; readonly address: string };
  readonly answer: InviteRsvpAnswer;
  readonly nowMillis: number;
}): string | null {
  const { invite, responder, answer } = options;
  if (invite.recurrenceId !== undefined && invite.recurrenceId !== "") return null;
  const organizerAddress = invite.organizer?.address?.trim() ?? "";
  const uid = invite.uid?.trim() ?? "";
  if (uid === "" || organizerAddress === "") return null;
  const stamp = utcStamp(options.nowMillis);
  const lines: Array<string> = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Maildust//EN",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `SEQUENCE:${invite.sequence}`,
  ];
  const start = timeLine("DTSTART", invite.start, invite.allDay);
  if (start !== null) lines.push(start);
  const end = timeLine("DTEND", invite.end, invite.allDay);
  if (end !== null) lines.push(end);
  if (invite.title.trim() !== "") lines.push(`SUMMARY:${escapeIcsText(invite.title.trim())}`);
  const organizerCn =
    invite.organizer?.name !== null &&
    invite.organizer?.name !== undefined &&
    invite.organizer.name.trim() !== ""
      ? `;CN=${escapeIcsParam(invite.organizer.name)}`
      : "";
  lines.push(`ORGANIZER${organizerCn}:mailto:${organizerAddress}`);
  const attendeeCn =
    responder.name !== null && responder.name.trim() !== ""
      ? `;CN=${escapeIcsParam(responder.name)}`
      : "";
  lines.push(
    `ATTENDEE;PARTSTAT=${PARTSTAT[answer]}${attendeeCn}:mailto:${responder.address.trim()}`,
  );
  lines.push("END:VEVENT", "END:VCALENDAR", "");
  return lines.map(foldIcsLine).join("\r\n");
}
