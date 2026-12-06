// @effect-diagnostics globalDate:off -- Snooze times are local calendar days and clock times, which local Date arithmetic expresses directly.
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { parseSnoozeTime } from "./snoozeTimes.ts";

const now = fc.date({
  min: new Date(2024, 0, 1),
  max: new Date(2030, 11, 31),
  noInvalidDate: true,
});

describe("parseSnoozeTime", () => {
  it("lands months ahead in the month asked for, at month ends too", () => {
    fc.assert(
      fc.property(now, fc.integer({ min: 1, max: 6 }), (from, months) => {
        const result = parseSnoozeTime(`${months} months`, from);
        expect(result).not.toBeNull();
        const monthsAhead =
          ((result?.getFullYear() ?? 0) - from.getFullYear()) * 12 +
          (result?.getMonth() ?? 0) -
          from.getMonth();
        expect(monthsAhead).toBe(months);
      }),
    );
  });

  it("reads midnight as the start of the day after", () => {
    fc.assert(
      fc.property(
        now,
        fc.constantFrom(["midnight", 1] as const, ["tomorrow midnight", 2] as const),
        (from, [typed, daysAhead]) => {
          const expected = new Date(
            from.getFullYear(),
            from.getMonth(),
            from.getDate() + daysAhead,
          );
          expect(parseSnoozeTime(typed, from)).toEqual(expected);
        },
      ),
    );
  });

  it("is always ahead of now, and no other answer is ever given", () => {
    fc.assert(
      fc.property(
        now,
        fc
          .array(
            fc.constantFrom(
              "tomorrow",
              "fri",
              "next",
              "monday",
              "3pm",
              "9",
              "10:30",
              "jan",
              "5",
              "2",
              "weeks",
              "days",
              "tonight",
              "noon",
              "midnight",
              "am",
              "pm",
              "in",
              "at",
            ),
            { minLength: 1, maxLength: 4 },
          )
          .map((words) => words.join(" ")),
        (from, typed) => {
          const result = parseSnoozeTime(typed, from);
          if (result !== null) expect(result.getTime()).toBeGreaterThan(from.getTime());
        },
      ),
    );
  });
});
