import * as Schema from "effect/Schema";

import { EmailAddress, IsoDateTime, NonEmptyString } from "./baseSchemas.ts";
import { MessageRef } from "./mail.ts";
import { UnsubscribeMethodKind } from "./unsubscribeOffer.ts";

/** Chosen by the server for one run of the page method. */
export const UnsubscribeAttemptId = NonEmptyString.pipe(Schema.brand("UnsubscribeAttemptId"));
export type UnsubscribeAttemptId = typeof UnsubscribeAttemptId.Type;

export const UnsubscribeInput = Schema.Struct({
  message: MessageRef,
  /**
   * Whether this client can finish a web page out of sight: true only in the desktop app. A
   * browser client passes false and gets `needsYou` with reason `openPage` instead of `runPage`.
   */
  canRunPage: Schema.Boolean,
});
export type UnsubscribeInput = typeof UnsubscribeInput.Type;

export const UnsubscribeNeedsYouReason = Schema.Literals([
  "openPage",
  "loginRequired",
  "captcha",
  "notConfirmed",
  "noForm",
]);
export type UnsubscribeNeedsYouReason = typeof UnsubscribeNeedsYouReason.Type;

export const UnsubscribeFailureReason = Schema.Literals([
  "nothingOffered",
  "rejected",
  "unreachable",
  "timedOut",
  "sendFailed",
  "pageFailed",
  "expired",
]);
export type UnsubscribeFailureReason = typeof UnsubscribeFailureReason.Type;

/**
 * How a desktop client's out-of-sight page run ended. `needsYou.pageId` names the page, kept ready
 * in the desktop shell so the user can finish it by hand.
 */
export const UnsubscribePageResult = Schema.TaggedUnion({
  done: {},
  needsYou: {
    reason: Schema.Literals(["loginRequired", "captcha", "notConfirmed", "noForm"]),
    pageId: NonEmptyString,
  },
  failed: { reason: Schema.Literals(["unreachable", "timedOut", "pageFailed"]) },
});
export type UnsubscribePageResult = typeof UnsubscribePageResult.Type;

/**
 * Where an unsubscribe stands. `done` is final; `runPage` asks the desktop client to run the page
 * method and report back with `unsubscribe.reportPage`; `needsYou` means the user has to finish,
 * on `url` or on the page the desktop kept; `failed` means every offered method failed.
 */
export const UnsubscribeOutcome = Schema.TaggedUnion({
  done: { method: UnsubscribeMethodKind, alreadyDone: Schema.Boolean, at: IsoDateTime },
  runPage: { attemptId: UnsubscribeAttemptId, url: NonEmptyString, address: EmailAddress },
  needsYou: { reason: UnsubscribeNeedsYouReason, url: Schema.NullOr(NonEmptyString) },
  failed: { reason: UnsubscribeFailureReason },
});
export type UnsubscribeOutcome = typeof UnsubscribeOutcome.Type;

export const UnsubscribeReportPageInput = Schema.Struct({
  attemptId: UnsubscribeAttemptId,
  result: UnsubscribePageResult,
});
export type UnsubscribeReportPageInput = typeof UnsubscribeReportPageInput.Type;

const NEEDS_YOU_TEXT: Record<UnsubscribeNeedsYouReason, string> = {
  openPage: "Finish on the list's page",
  loginRequired: "The page wants you to sign in",
  captcha: "The page wants a human check",
  notConfirmed: "Check the page to finish",
  noForm: "Finish on the list's page",
};

const FAILURE_TEXT: Record<UnsubscribeFailureReason, string> = {
  nothingOffered: "No way to unsubscribe",
  rejected: "The list refused",
  unreachable: "The list could not be reached",
  timedOut: "The list did not answer",
  sendFailed: "The unsubscribe email did not go out",
  pageFailed: "The page did not work",
  expired: "Took too long, try again",
};

/** A few words for the UI about where an unsubscribe ended. */
export function describeUnsubscribeOutcome(outcome: UnsubscribeOutcome): string {
  switch (outcome._tag) {
    case "done":
      return outcome.alreadyDone ? "Already unsubscribed" : "Unsubscribed";
    case "runPage":
      return "Unsubscribing…";
    case "needsYou":
      return NEEDS_YOU_TEXT[outcome.reason];
    case "failed":
      return FAILURE_TEXT[outcome.reason];
  }
}
