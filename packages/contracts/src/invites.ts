import * as Schema from "effect/Schema";

import { AttachmentId, NonNegativeInt } from "./baseSchemas.ts";

/** What the calendar part asks for: a new or changed event, its cancellation, or an answer. */
export const InviteMethod = Schema.Literals(["request", "cancel", "reply", "publish", "other"]);
export type InviteMethod = typeof InviteMethod.Type;

export const InviteStatus = Schema.Literals(["confirmed", "tentative", "cancelled"]);
export type InviteStatus = typeof InviteStatus.Type;

/** An attendee's answer, from the calendar part's `PARTSTAT`. */
export const InviteResponse = Schema.Literals([
  "accepted",
  "declined",
  "tentative",
  "delegated",
  "pending",
]);
export type InviteResponse = typeof InviteResponse.Type;

export const InvitePerson = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  address: Schema.NullOr(Schema.String),
  /** True when the address is one the owner sends from. */
  isOwner: Schema.Boolean,
});
export type InvitePerson = typeof InvitePerson.Type;

export const InviteAttendee = Schema.Struct({
  ...InvitePerson.fields,
  response: InviteResponse,
});
export type InviteAttendee = typeof InviteAttendee.Type;

/**
 * The first event of a message's calendar part. Times are UTC ISO date-times; for an all-day event
 * they are plain ISO dates (`2026-12-04`) and the end date is exclusive, as calendars write it. A
 * cancellation or a reply may name its event without a time, and then has no start.
 */
export const CalendarInvite = Schema.Struct({
  /** The calendar part Calendar opens. */
  attachmentId: AttachmentId,
  /** That part and its copies, which the invite stands in for among the files. */
  attachmentIds: Schema.Array(AttachmentId),
  method: InviteMethod,
  status: Schema.NullOr(InviteStatus),
  sequence: NonNegativeInt,
  uid: Schema.NullOr(Schema.String),
  title: Schema.String,
  start: Schema.NullOr(Schema.String),
  end: Schema.NullOr(Schema.String),
  allDay: Schema.Boolean,
  location: Schema.NullOr(Schema.String),
  /** A Teams, Zoom, Meet or Webex link found in the event, if one is plain to see. */
  meetingUrl: Schema.NullOr(Schema.String),
  organizer: Schema.NullOr(InvitePerson),
  /** People invited, without rooms and other resources: at most a hundred, the owner kept. */
  attendees: Schema.Array(InviteAttendee),
  /** People invited beyond those listed, not counting the organiser. */
  moreAttendees: NonNegativeInt,
  /** A simple repeat rule in words, such as "Every week on Monday". */
  repeat: Schema.NullOr(Schema.String),
  /** Present when the event updates a single occurrence of a recurring series. */
  recurrenceId: Schema.optionalKey(Schema.String),
});
export type CalendarInvite = typeof CalendarInvite.Type;
