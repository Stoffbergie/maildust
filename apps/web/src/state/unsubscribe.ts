import {
  MAIL_METHODS,
  describeUnsubscribeOutcome,
  type ConversationSummary,
  type MessageDetail,
  type UnsubscribeOutcome,
} from "@maildust/contracts";
import * as Exit from "effect/Exit";

import { displayName } from "../lib/addresses";
import { openWebLink } from "../lib/links";
import { showToast } from "../lib/toasts";
import { pluralize } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { actOnMessages, clearUndo, queueMoveBack, setUndo } from "./actions";
import { failureOf } from "./loadable";
import { actOnOpenDetail, openDetailMight } from "./openMessage";
import { type UnsubscribeQuestion, ask, closeQuestion, questionTarget } from "./questions";
import { currentScopeAtom, memberSummary, refOf } from "./scopes";
import {
  acknowledgeOpenConversation,
  openConversationAtom,
  stepPastRows,
  targetRows,
} from "./selection";
import { asSummary, conversationsEmptiedBy, findSenderMail, inInboxOnly } from "./sweep";

const TOAST_ID = "unsubscribe";

export function openMessageOffersUnsubscribe(): boolean {
  return openDetailMight((detail) => detail.unsubscribe !== undefined);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "Maildust couldn't reach the list.";
}

function runServer(detail: MessageDetail) {
  return runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.unsubscribeRun]({
        message: refOf(detail.summary),
        canRunPage: window.maildustDesktop !== undefined,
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
  const desktop = window.maildustDesktop;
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
  const desktop = window.maildustDesktop;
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

type Attempt =
  | { readonly _tag: "finished"; readonly finished: Finished }
  | { readonly _tag: "failed"; readonly description: string | undefined };

/**
 * Unsubscribes the best way the message offers: one click, an email or its page finished out of
 * sight in the desktop shell.
 */
async function attemptUnsubscribe(detail: MessageDetail): Promise<Attempt> {
  showToast({ id: TOAST_ID, title: "Unsubscribing…", timeout: 0 });
  const exit = await runServer(detail);
  if (Exit.isFailure(exit)) {
    return { _tag: "failed", description: errorText(failureOf(exit)) };
  }
  let finished: Finished | null = { outcome: exit.value, pageId: null };
  if (exit.value._tag === "runPage") finished = await finishPage(exit.value);
  if (finished === null) return { _tag: "failed", description: undefined };
  return { _tag: "finished", finished };
}

/**
 * Asks how to unsubscribe from the list the open message came from: only unsubscribe, or also
 * settle this conversation and the sender's other inbox mail.
 */
export function askToUnsubscribe(): Promise<void> {
  return actOnOpenDetail("unsubscribe", askAbout);
}

async function askAbout(detail: MessageDetail) {
  const open = appAtomRegistry.get(openConversationAtom);
  const [row] = targetRows();
  if (open === null || row === undefined || row.conversationId !== detail.summary.conversationId) {
    return;
  }
  await askToUnsubscribeFrom(row, detail);
}

export async function askToUnsubscribeFrom(row: ConversationSummary, detail: MessageDetail) {
  if (detail.unsubscribe === undefined) return;
  const target = questionTarget();
  const memberIds = new Set<string>(row.members.map((member) => member.id));
  const found = (await findSenderMail(refOf(detail.summary))) ?? [];
  ask(
    {
      _tag: "unsubscribe",
      detail,
      row,
      scopeKey: appAtomRegistry.get(currentScopeAtom),
      senderName: detail.summary.fromDisplay ?? displayName(detail.summary.from),
      others: found.filter((ref) => !memberIds.has(ref.id)),
    },
    target,
  );
}

/** Unsubscribes and leaves the mail where it is. The outcome is said in a few words. */
export async function unsubscribeOnly(question: UnsubscribeQuestion) {
  closeQuestion();
  acknowledgeOpenConversation(question.row.conversationId);
  const attempt = await attemptUnsubscribe(question.detail);
  if (attempt._tag === "failed") {
    showToast({
      id: TOAST_ID,
      title: "Not unsubscribed",
      description: attempt.description,
      tone: "error",
    });
    return;
  }
  report(attempt.finished);
}

function unsubscribedWords(finished: Finished, senderName: string): string {
  const outcome = finished.outcome;
  if (outcome._tag === "done" && !outcome.alreadyDone) return `Unsubscribed from ${senderName}`;
  return describeUnsubscribeOutcome(outcome);
}

/**
 * Settles this conversation's inbox mail and the sender's other inbox mail at once, then
 * unsubscribes. One toast says both, counting what Mail settled; Undo brings the mail back but
 * cannot take the unsubscribe back.
 */
export async function unsubscribeAndSettle(question: UnsubscribeQuestion) {
  closeQuestion();
  const { row, detail } = question;
  const conversation = inInboxOnly(row.members.map((member) => memberSummary(row, member)));
  const others = question.others.map((ref) => asSummary(ref, detail.summary));
  const leavingIds = new Set<string>([...conversation, ...others].map((message) => message.id));
  stepPastRows(conversationsEmptiedBy(leavingIds), "user", row.conversationId);
  const settling = Promise.all([
    actOnMessages({ _tag: "archive" }, conversation, {
      scopeKey: question.scopeKey,
      collectUndo: true,
      onlyFromInbox: true,
    }),
    actOnMessages({ _tag: "archive" }, others, { collectUndo: true, onlyFromInbox: true }),
  ]);
  const [attempt, results] = await Promise.all([attemptUnsubscribe(detail), settling]);
  const undoSteps = results.flatMap((result) =>
    result.moveBack === null ? [] : [result.moveBack],
  );
  const settledCount = results.reduce((total, result) => total + result.applied, 0);
  const settled = settledCount === 0 ? "" : `. ${pluralize(settledCount, "email")} settled`;
  const run = () => {
    clearUndo(run);
    for (const moveBack of undoSteps) queueMoveBack(moveBack);
  };
  if (undoSteps.length > 0) setUndo({ label: `${pluralize(settledCount, "email")} settled`, run });
  const undoAction = undoSteps.length > 0 ? { label: "Undo", run } : undefined;
  if (attempt._tag === "failed") {
    showToast({
      id: TOAST_ID,
      title: `Not unsubscribed${settled}`,
      description: attempt.description,
      tone: "error",
      action: undoAction,
    });
    return;
  }
  const { finished } = attempt;
  const title = `${unsubscribedWords(finished, question.senderName)}${settled}`;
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
    action: undoAction,
  });
}
