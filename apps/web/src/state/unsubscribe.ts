import {
  MAIL_METHODS,
  describeUnsubscribeOutcome,
  type MessageDetail,
  type UnsubscribeOutcome,
} from "@mailbridge/contracts";
import * as Exit from "effect/Exit";

import { openWebLink } from "../lib/links";
import { showToast } from "../lib/toasts";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { failureOf } from "./loadable";
import { actOnOpenDetail, openDetailMight } from "./openMessage";
import { refOf } from "./scopes";
import { acknowledgeOpenConversation } from "./selection";

const TOAST_ID = "unsubscribe";

export function openMessageOffersUnsubscribe(): boolean {
  return openDetailMight((detail) => detail.unsubscribe !== undefined);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "Mailbridge couldn't reach the list.";
}

function runServer(detail: MessageDetail) {
  return runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.unsubscribeRun]({
        message: refOf(detail.summary),
        canRunPage: window.mailbridgeDesktop !== undefined,
      }),
    ),
  );
}

interface Finished {
  readonly outcome: UnsubscribeOutcome;
  /** The page the desktop shell kept loaded, when it stopped for the user. */
  readonly pageId: string | null;
}

/** Finishes a page the server handed over, out of sight in the desktop shell, and reports back. */
async function finishPage(
  outcome: Extract<UnsubscribeOutcome, { _tag: "runPage" }>,
): Promise<Finished | null> {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) {
    return { outcome: { _tag: "needsYou", reason: "openPage", url: outcome.url }, pageId: null };
  }
  const result = await desktop.runUnsubscribePage({ url: outcome.url, address: outcome.address });
  const reported = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.unsubscribeReportPage]({ attemptId: outcome.attemptId, result }),
    ),
  );
  if (Exit.isFailure(reported)) return null;
  return {
    outcome: reported.value,
    pageId: result._tag === "needsYou" ? result.pageId : null,
  };
}

function showPage(finished: Finished) {
  const desktop = window.mailbridgeDesktop;
  if (finished.pageId !== null && desktop !== undefined) {
    void desktop.showUnsubscribePage(finished.pageId).then((shown) => {
      if (shown) return;
      if (finished.outcome._tag === "needsYou" && finished.outcome.url !== null) {
        openWebLink(finished.outcome.url);
      }
    });
    return;
  }
  if (finished.outcome._tag === "needsYou" && finished.outcome.url !== null) {
    openWebLink(finished.outcome.url);
  }
}

function report(finished: Finished) {
  const title = describeUnsubscribeOutcome(finished.outcome);
  if (finished.outcome._tag === "needsYou") {
    showToast({
      id: TOAST_ID,
      title,
      timeout: 0,
      action: { label: "Show page", run: () => showPage(finished) },
    });
    return;
  }
  showToast({
    id: TOAST_ID,
    title,
    tone: finished.outcome._tag === "failed" ? "error" : "neutral",
  });
}

/**
 * Unsubscribes from the list the open message came from, the best way it offers: one click, an
 * email or its page finished out of sight. The outcome is said in a few words; when the page needs
 * the user, it is one click away.
 */
export function unsubscribeFromOpen(): Promise<void> {
  return actOnOpenDetail("unsubscribe", unsubscribeFrom);
}

async function unsubscribeFrom(detail: MessageDetail) {
  if (detail.unsubscribe === undefined) return;
  acknowledgeOpenConversation(detail.summary.conversationId);
  showToast({ id: TOAST_ID, title: "Unsubscribing…", timeout: 0 });
  const exit = await runServer(detail);
  if (Exit.isFailure(exit)) {
    showToast({
      id: TOAST_ID,
      title: "Not unsubscribed",
      description: errorText(failureOf(exit)),
      tone: "error",
    });
    return;
  }
  let finished: Finished | null = { outcome: exit.value, pageId: null };
  if (exit.value._tag === "runPage") finished = await finishPage(exit.value);
  if (finished === null) {
    showToast({ id: TOAST_ID, title: "Not unsubscribed", tone: "error" });
    return;
  }
  report(finished);
}
