import type { SnoozeMark } from "@maildust/contracts";
import { dateFromKey, daysBetween } from "@maildust/shared/timeWords";

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const SHORT_WEEKDAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const LONG_WEEKDAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const SHORT_MONTH_DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const SHORT_MONTH_DAY_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const LONG_DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const LONG_DAY_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

const THIS_WEEK_DAYS = 6;

/**
 * When a snooze ends, as a list's time slot and the snooze menu show it: "6:53 PM" today,
 * "Thu 8:00 AM" within the week, then "Dec 15, 8:00 AM".
 */
export function shortWakeTime(wakeAt: Date, now: Date = new Date()): string {
  const days = daysBetween(now, wakeAt);
  const time = TIME_FORMAT.format(wakeAt);
  if (days <= 0) return time;
  if (days <= THIS_WEEK_DAYS) return `${SHORT_WEEKDAY_FORMAT.format(wakeAt)} ${time}`;
  if (wakeAt.getFullYear() === now.getFullYear()) {
    return `${SHORT_MONTH_DAY_FORMAT.format(wakeAt)}, ${time}`;
  }
  return `${SHORT_MONTH_DAY_YEAR_FORMAT.format(wakeAt)}, ${time}`;
}

/**
 * When a snooze ends, in a sentence: "today, 6:53 PM", "Thursday, 8:00 AM" within the week,
 * then "Tuesday, December 15, 8:00 AM".
 */
export function longWakeTime(wakeAt: Date, now: Date = new Date()): string {
  const days = daysBetween(now, wakeAt);
  const time = TIME_FORMAT.format(wakeAt);
  if (days <= 0) return `today, ${time}`;
  if (days <= THIS_WEEK_DAYS) return `${LONG_WEEKDAY_FORMAT.format(wakeAt)}, ${time}`;
  return `${longDay(wakeAt, now)}, ${time}`;
}

/** A day in full: "Friday, December 4", with the year only when it is not this year's. */
export function longDay(day: Date, now: Date = new Date()): string {
  if (day.getFullYear() === now.getFullYear()) return LONG_DAY_FORMAT.format(day);
  return LONG_DAY_YEAR_FORMAT.format(day);
}

/** The reader's line for a deadline: "Due Friday, December 4", "Due tomorrow, Friday, …". */
export function dueLine(dueOn: string, now: Date = new Date()): string | null {
  const due = dateFromKey(dueOn);
  if (due === null) return null;
  const days = daysBetween(now, due);
  if (days < 0) return null;
  if (days === 0) return `Due today, ${longDay(due, now)}`;
  if (days === 1) return `Due tomorrow, ${longDay(due, now)}`;
  return `Due ${longDay(due, now)}`;
}

/**
 * What a snoozed row says in its time slot under Snoozed: the wake time, or "If no reply · <time>"
 * for follow-up reminders.
 */
export function snoozedTimeLabel(mark: SnoozeMark, now: Date = new Date()): string {
  const time = shortWakeTime(new Date(mark.wakeAt), now);
  if (mark.reason._tag === "noReply") return `If no reply · ${time}`;
  return time;
}

/**
 * What a returned row says in place of its time until it is opened: "No reply" for a follow-up
 * reminder, "Back, due today" or "Back, due tomorrow" when it was snoozed to its deadline and
 * that is close, else "Back from snooze".
 */
export function returnedLabel(mark: SnoozeMark, now: Date = new Date()): string {
  if (mark.reason._tag === "noReply") return "No reply";
  if (mark.reason._tag === "beforeDue") {
    const due = dateFromKey(mark.reason.dueOn);
    const days = due === null ? -1 : daysBetween(now, due);
    if (days === 0) return "Back, due today";
    if (days === 1) return "Back, due tomorrow";
  }
  return "Back from snooze";
}
