import {
  MAIL_METHODS,
  type ConversationId,
  type ConversationSummary,
  type SnoozeCommand,
} from "@maildust/contracts";
import { saysItIsBack, stateOf } from "@maildust/shared/threadStatus";
import * as Exit from "effect/Exit";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { refreshAllLists } from "./lists";
import { failureOf } from "./loadable";
import { addOverride, refreshCountsWhenSettled, settleOverride, targetOf } from "./snoozeOverrides";

/**
 * Sends a snooze command for these rows, then reads the lists and counts again. Resolves to null
 * when the server applied it, else to why not, in the words to show.
 */
export async function sendSnoozeCommand(
  command: SnoozeCommand,
  rows: ReadonlyArray<ConversationSummary>,
): Promise<string | null> {
  if (rows.length === 0) return null;
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.snoozeApply]({ command, targets: rows.map(targetOf) }),
    ),
  );
  refreshCountsWhenSettled();
  refreshAllLists();
  if (Exit.isSuccess(exit)) return null;
  const failure = failureOf(exit);
  return failure instanceof Error ? failure.message : "Maildust's server did not answer.";
}

/**
 * Which of these conversations the server now holds back under Snoozed. One that got new mail
 * stays in the inbox. When Snoozed cannot be read, none, and the lists' next read settles them.
 */
export async function heldBackAmong(
  conversationIds: ReadonlySet<ConversationId>,
): Promise<ReadonlySet<ConversationId>> {
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.conversationsList]({ scope: { _tag: "snoozed" } }),
    ),
  );
  if (Exit.isFailure(exit)) return new Set();
  const snoozed = new Set(exit.value.conversations.map((row) => row.conversationId));
  return new Set([...conversationIds].filter((conversationId) => snoozed.has(conversationId)));
}

/**
 * A returned conversation was opened or acted on: from now on it loses its mark but keeps its
 * place in the inbox. Quiet, because nothing is lost if it fails.
 */
export function dismissReturned(rows: ReadonlyArray<ConversationSummary>) {
  const returned = rows.filter((row) => saysItIsBack(stateOf(row.snooze)));
  if (returned.length === 0) return;
  const id = addOverride("openedByOwner", returned, null);
  void sendSnoozeCommand({ _tag: "dismiss" }, returned).then((problem) =>
    settleOverride(id, problem === null),
  );
}

/** Clears a snooze or follow-up hold completely, removing it from Inbox and Snoozed. */
export async function clearSnoozeHold(
  rows: ReadonlyArray<ConversationSummary>,
): Promise<string | null> {
  if (rows.length === 0) return null;
  const id = addOverride("clearedByOwner", rows, null);
  const problem = await sendSnoozeCommand({ _tag: "clear" }, rows);
  settleOverride(id, problem === null);
  return problem;
}
