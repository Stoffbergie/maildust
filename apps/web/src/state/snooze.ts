import type { ConversationSummary, SnoozeReason } from "@mailbridge/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";

import { longWakeTime } from "../lib/snoozeWords";
import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { clearUndo, setUndo } from "./actions";
import { isInboxSource } from "./inboxOrder";
import { dropConversations } from "./lists";
import { sendSnoozeCommand } from "./snoozeCommands";
import { addOverride, removeOverride, settleOverride } from "./snoozeOverrides";
import { listSourceFromKey, locationOf } from "./scopes";
import { currentListKeyAtom, stepPastRows, targetRows } from "./selection";

/**
 * Whether the snooze menu is open, so H can open it from anywhere, and when it opened: its times
 * are worked out from that moment.
 */
export const snoozeMenuAtom = Atom.make({ open: false, openedAt: 0 }).pipe(Atom.keepAlive);

export function setSnoozeMenuOpen(open: boolean) {
  appAtomRegistry.update(snoozeMenuAtom, (current) => {
    if (current.open === open) return current;
    return { open, openedAt: open ? Date.now() : current.openedAt };
  });
}

function isSnoozedSource(source: ReturnType<typeof listSourceFromKey>): boolean {
  if (source._tag !== "scope") return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "snoozed";
}

function snoozedLabel(count: number, wakeAt: Date): string {
  const until = longWakeTime(wakeAt);
  if (count === 1) return `Snoozed until ${until}`;
  return `${count.toLocaleString()} conversations snoozed until ${until}`;
}

/**
 * Snoozes conversations until `wakeAt`. From the inbox they leave at once and the next
 * conversation opens; the toast says until when, with Undo.
 */
export async function snoozeConversations(
  rows: ReadonlyArray<ConversationSummary>,
  wakeAt: Date,
  reason: SnoozeReason,
) {
  if (rows.length === 0) return;
  const conversationIds = new Set(rows.map((row) => row.conversationId));
  const source = listSourceFromKey(appAtomRegistry.get(currentListKeyAtom));
  if (isInboxSource(source)) stepPastRows(conversationIds);
  const overrideId = addOverride("hideFromInbox", rows);
  const done = await sendSnoozeCommand(
    {
      _tag: "snooze",
      wakeAt: DateTime.formatIso(DateTime.makeUnsafe(wakeAt.getTime())),
      reason,
    },
    rows,
  );
  settleOverride(overrideId, done);
  if (!done) {
    showToast({ title: "Couldn't snooze", tone: "error" });
    return;
  }
  dropConversations(conversationIds, isInboxSource);
  const label = snoozedLabel(rows.length, wakeAt);
  const run = () => {
    clearUndo(run);
    removeOverride(overrideId);
    void sendSnoozeCommand({ _tag: "cancel" }, rows);
  };
  setUndo({ label, run });
  showToast({ title: label, action: { label: "Undo", run }, id: "undo" });
}

/** Snoozes the picked conversations, or the open one. */
export function snoozeTargets(wakeAt: Date, reason: SnoozeReason) {
  void snoozeConversations(targetRows(), wakeAt, reason);
}

/** "Back to inbox" from Snoozed: the conversations return now, marked, and the next one opens. */
export async function returnToInbox(rows: ReadonlyArray<ConversationSummary>) {
  const snoozed = rows.filter((row) => row.snooze?._tag === "snoozed");
  if (snoozed.length === 0) return;
  const conversationIds = new Set(snoozed.map((row) => row.conversationId));
  const source = listSourceFromKey(appAtomRegistry.get(currentListKeyAtom));
  if (isSnoozedSource(source)) stepPastRows(conversationIds);
  const overrideId = addOverride("hideFromSnoozed", snoozed);
  const done = await sendSnoozeCommand({ _tag: "wake" }, snoozed);
  settleOverride(overrideId, done);
  if (!done) {
    showToast({ title: "Couldn't bring it back", tone: "error" });
    return;
  }
  dropConversations(conversationIds, isSnoozedSource);
}

/** Whether every conversation an action would take is snoozed, so it can go back to the inbox. */
export function targetsAreSnoozed(): boolean {
  const rows = targetRows();
  return rows.length > 0 && rows.every((row) => row.snooze?._tag === "snoozed");
}
