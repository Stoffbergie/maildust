import { MAIL_METHODS, type ConversationSummary, type SnoozeCommand } from "@mailbridge/contracts";
import * as Exit from "effect/Exit";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { refreshAllLists } from "./lists";
import { failureOf } from "./loadable";
import { scopeCounts } from "./mailData";
import { addOverride, settleOverride, targetOf } from "./snoozeOverrides";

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
  void scopeCounts.refresh();
  refreshAllLists();
  if (Exit.isSuccess(exit)) return null;
  const failure = failureOf(exit);
  return failure instanceof Error ? failure.message : "Mailbridge's server did not answer.";
}

/**
 * A returned conversation was opened or acted on: from now on it is an ordinary row, sorted by
 * its own time. Quiet, because nothing is lost if it fails.
 */
export function dismissReturned(rows: ReadonlyArray<ConversationSummary>) {
  const returned = rows.filter((row) => row.snooze?._tag === "returned");
  if (returned.length === 0) return;
  const id = addOverride("unmark", returned);
  void sendSnoozeCommand({ _tag: "dismiss" }, returned).then((problem) =>
    settleOverride(id, problem === null),
  );
}
