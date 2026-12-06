import type { ConversationSummary } from "@maildust/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { orderInbox } from "./inboxOrder";

const BASE = Date.UTC(2026, 11, 1);

const row = fc
  .record({
    id: fc.integer({ min: 1, max: 40 }),
    minutes: fc.integer({ min: 0, max: 30 }),
    flagged: fc.boolean(),
    snooze: fc.constantFrom(undefined, "returned", "seen", "snoozed"),
    wakeMinutes: fc.integer({ min: 0, max: 30 }),
  })
  .map(
    ({ id, minutes, flagged, snooze, wakeMinutes }) =>
      ({
        isFlagged: flagged,
        latest: { id: String(id), receivedAt: new Date(BASE + minutes * 60_000).toISOString() },
        ...(snooze === undefined
          ? {}
          : {
              snooze: { _tag: snooze, wakeAt: new Date(BASE + wakeMinutes * 60_000).toISOString() },
            }),
      }) as unknown as ConversationSummary,
  );

const rows = fc.uniqueArray(row, { selector: (each) => each.latest.id, maxLength: 25 });

describe("orderInbox", () => {
  it("gives one order whatever order the rows arrive in", () => {
    fc.assert(
      fc.property(rows, fc.func(fc.integer()), (list, shuffleKey) => {
        const shuffled = list
          .map((each, index) => ({ each, key: shuffleKey(index) }))
          .toSorted((left, right) => left.key - right.key)
          .map(({ each }) => each);
        expect(orderInbox(shuffled)).toEqual(orderInbox(list));
      }),
    );
  });

  it("keeps every row exactly once, flagged ones first", () => {
    fc.assert(
      fc.property(rows, (list) => {
        const idsBefore = list.map((each) => Number(each.latest.id)).toSorted((l, r) => l - r);
        const ordered = orderInbox(list);
        expect(ordered.map((each) => Number(each.latest.id)).toSorted((l, r) => l - r)).toEqual(
          idsBefore,
        );
        const firstPlain = ordered.findIndex((each) => !each.isFlagged);
        if (firstPlain !== -1) {
          expect(ordered.slice(firstPlain).some((each) => each.isFlagged)).toBe(false);
        }
      }),
    );
  });
});
