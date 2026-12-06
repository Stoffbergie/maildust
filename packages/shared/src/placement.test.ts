import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { listOf, mailPlaceOf, placementOf, type MailPlace } from "./placement.ts";
import type { ThreadState } from "./threadStatus.ts";

const place = fc.constantFrom<MailPlace>("recentInbox", "oldInbox", "archiveOnly", "elsewhere");
const state = fc.constantFrom<ThreadState>("none", "snoozed", "returned", "seen");

describe("placementOf", () => {
  it("keeps a flagged conversation in the inbox unless a snooze holds its inbox mail", () => {
    fc.assert(
      fc.property(place, state, (mail, threadState) => {
        const placement = placementOf({ mail, state: threadState, flagged: true });
        const heldBySnooze =
          threadState === "snoozed" && (mail === "recentInbox" || mail === "oldInbox");
        expect(placement).toBe(heldBySnooze ? "snoozed" : "flagged");
        expect(listOf(placement)).toBe(heldBySnooze ? "snoozed" : "inbox");
      }),
    );
  });

  it("puts a conversation that has left every inbox in no inbox list", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<MailPlace>("archiveOnly", "elsewhere"),
        state,
        (mail, threadState) => {
          const placement = placementOf({ mail, state: threadState, flagged: false });
          expect(listOf(placement)).not.toBe("inbox");
          expect(listOf(placement)).not.toBe("snoozed");
        },
      ),
    );
  });

  it("reads inbox mail older than the inbox start as old, and from the start on as recent", () => {
    fc.assert(
      fc.property(
        fc.nat(),
        fc.integer({ min: -1, max: 1 }),
        fc.boolean(),
        (startsAt, offset, archived) => {
          const newestAt = startsAt + offset;
          const mail = mailPlaceOf({ inboxNewestAt: newestAt, archived }, startsAt);
          expect(mail).toBe(offset < 0 ? "oldInbox" : "recentInbox");
        },
      ),
    );
  });
});
