// @effect-diagnostics globalDate:off -- Calendar days are built in UTC to write and check invite files.
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { readInvite } from "./calendarInvite.ts";

const DAY = 86_400_000;
const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const MONTHS = [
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

function compact(date: Date): string {
  return date.toISOString().slice(0, 10).replaceAll("-", "");
}

function inWords(date: Date, startYear: number): string {
  const base = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return date.getUTCFullYear() === startYear ? base : `${base} ${date.getUTCFullYear()}`;
}

function mondayWeek(millis: number): number {
  const day = Math.floor(millis / DAY);
  return Math.floor((day + 3) / 7);
}

describe("readInvite", () => {
  it("names the real last time of a weekly all-day series", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2024, 0, 1) / DAY, max: Date.UTC(2028, 0, 1) / DAY }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 1, max: 4 }),
        fc.subarray([0, 1, 2, 3, 4, 5, 6], { minLength: 0, maxLength: 3 }),
        (startDay, span, interval, extraDays) => {
          const start = new Date(startDay * DAY);
          const until = new Date((startDay + span) * DAY);
          const weekdays = [...new Set([start.getUTCDay(), ...extraDays])].sort();
          const byDay = weekdays.map((weekday) => CODES[weekday]).join(",");
          let last = start;
          for (let day = startDay; day <= startDay + span; day += 1) {
            const date = new Date(day * DAY);
            const weeks = mondayWeek(day * DAY) - mondayWeek(startDay * DAY);
            if (weekdays.includes(date.getUTCDay()) && weeks % interval === 0) last = date;
          }
          const text = [
            "BEGIN:VCALENDAR",
            "METHOD:REQUEST",
            "BEGIN:VEVENT",
            "UID:x",
            "SUMMARY:Standup",
            `DTSTART;VALUE=DATE:${compact(start)}`,
            `DTEND;VALUE=DATE:${compact(new Date((startDay + 1) * DAY))}`,
            `RRULE:FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${byDay};UNTIL=${compact(until)}`,
            "END:VEVENT",
            "END:VCALENDAR",
          ].join("\r\n");
          const reading = readInvite(text);
          expect(reading._tag).toBe("parsed");
          if (reading._tag !== "parsed") return;
          expect(
            reading.event.repeat?.endsWith(` until ${inWords(last, start.getUTCFullYear())}`),
          ).toBe(true);
        },
      ),
    );
  });
});
