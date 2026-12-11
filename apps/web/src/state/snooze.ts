import type { ConversationSummary, Mailbox, SnoozeReason } from "@maildust/contracts";
import { isHeldBack, stateOf } from "@maildust/shared/threadStatus";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";

import { longWakeTime } from "../lib/snoozeWords";
import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { clearUndo, setUndo } from "./actions";
import { isInboxSource } from "./inboxOrder";
import { dropConversations, refreshAllLists } from "./lists";
import { visibleMailboxesAtom } from "./mail";
import { clearSnoozeHold, heldBackAmong, sendSnoozeCommand } from "./snoozeCommands";
import { addOverride, removeOverride, settleOverride } from "./snoozeOverrides";
import { listSourceFromKey, locationOf } from "./scopes";
import { currentListKeyAtom, stepPastRows, targetListKey, targetRows } from "./selection";

/**
 * Whether the snooze menu is open, so H can open it from anywhere, and when it opened: its times
 * are worked out from that moment.
 */
export const snoozeMenuAtom = Atom.make({
  open: false,
  openedAt: 0,
  targetKey: "",
  instant: false,
}).pipe(Atom.keepAlive);

/** Conversations as one key, to notice when what the menu would snooze changes. */
export function targetKeyOf(rows: ReadonlyArray<ConversationSummary>): string {
  return rows.map((row) => row.conversationId).join(",");
}

export function setSnoozeMenuOpen(open: boolean, instant = false) {
  appAtomRegistry.update(snoozeMenuAtom, (current) => {
    if (current.open === open) return current;
    if (!open) return { ...current, open };
    return { open, openedAt: Date.now(), targetKey: targetKeyOf(targetRows()), instant };
  });
}

/**
 * Whether conversations can be snoozed: each must have a message in an inbox, since snoozing
 * holds inbox mail back and anything else would show nowhere.
 */
export function canSnoozeRows(
  rows: ReadonlyArray<ConversationSummary>,
  allMailboxes: ReadonlyArray<Mailbox>,
): boolean {
  const inboxIds = new Set(
    allMailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  return (
    rows.length > 0 &&
    rows.every((row) =>
      row.members.some(
        (member) =>
          inboxIds.has(member.mailboxId) || member.labels.some((label) => inboxIds.has(label)),
      ),
    )
  );
}

/**
 * Whether conversations outside the inbox can carry a follow-up reminder ("if no reply"): each
 * must hold a Sent or Settled message rather than Trash, Junk or Drafts.
 */
export function canFollowUpRows(
  rows: ReadonlyArray<ConversationSummary>,
  allMailboxes: ReadonlyArray<Mailbox>,
): boolean {
  const allowedIds = new Set(
    allMailboxes
      .filter((mailbox) => mailbox.role === "sent" || mailbox.role === "archive")
      .map((mailbox) => mailbox.id),
  );
  return (
    rows.length > 0 &&
    rows.every((row) =>
      row.members.some(
        (member) =>
          allowedIds.has(member.mailboxId) || member.labels.some((label) => allowedIds.has(label)),
      ),
    )
  );
}

export type SnoozeMode = "snooze" | "noReply" | "none";

/** What the snooze menu offers for these rows: regular snooze, follow-up reminder, or neither. */
export function snoozeModeFor(
  rows: ReadonlyArray<ConversationSummary>,
  allMailboxes: ReadonlyArray<Mailbox>,
): SnoozeMode {
  if (rows.length === 0) return "none";
  if (canSnoozeRows(rows, allMailboxes)) return "snooze";
  if (canFollowUpRows(rows, allMailboxes)) return "noReply";
  return "none";
}

export function canSnoozeTargets(): boolean {
  return (
    snoozeModeFor(targetRows(), appAtomRegistry.get(visibleMailboxesAtom).value ?? []) !== "none"
  );
}

function isSnoozedSource(source: ReturnType<typeof listSourceFromKey>): boolean {
  if (source._tag !== "scope") return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "snoozed";
}

function snoozedLabel(count: number, wakeAt: Date, reason: SnoozeReason): string {
  const until = longWakeTime(wakeAt);
  if (reason._tag === "noReply") {
    if (count === 1) return `Reminder if no reply, ${until}`;
    return `${count.toLocaleString()} reminders set for ${until}`;
  }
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
  const takenFrom = listSourceFromKey(targetListKey());
  if (isInboxSource(source)) stepPastRows(conversationIds);
  const wakeAtIso = DateTime.formatIso(DateTime.makeUnsafe(wakeAt.getTime()));
  const overrideId = addOverride("snoozedByOwner", rows, takenFrom, {
    wakeAt: wakeAtIso,
    reason,
  });
  const problem = await sendSnoozeCommand(
    {
      _tag: "snooze",
      wakeAt: wakeAtIso,
      reason,
    },
    rows,
  );
  settleOverride(overrideId, problem === null);
  if (problem !== null) {
    showToast({ title: "Couldn't snooze", description: problem, tone: "error" });
    return;
  }
  dropConversations(await heldBackAmong(conversationIds), isInboxSource);
  refreshAllLists();
  const label = snoozedLabel(rows.length, wakeAt, reason);
  let undone = false;
  const run = () => {
    if (undone) return;
    undone = true;
    clearUndo(run);
    removeOverride(overrideId);
    const cancelId = addOverride("cancelledByOwner", rows, {
      _tag: "scope",
      scopeKey: "snoozed",
    });
    void sendSnoozeCommand({ _tag: "cancel" }, rows).then((undoProblem) => {
      settleOverride(cancelId, undoProblem === null);
      if (undoProblem === null) return;
      showToast({ title: "Couldn't undo the snooze", description: undoProblem, tone: "error" });
    });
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
  const snoozed = rows.filter((row) => isHeldBack(stateOf(row.snooze)));
  if (snoozed.length === 0) return;
  const conversationIds = new Set(snoozed.map((row) => row.conversationId));
  const source = listSourceFromKey(appAtomRegistry.get(currentListKeyAtom));
  const takenFrom = listSourceFromKey(targetListKey());
  if (isSnoozedSource(source)) stepPastRows(conversationIds);
  const overrideId = addOverride("wokenByOwner", snoozed, takenFrom);
  const problem = await sendSnoozeCommand({ _tag: "wake" }, snoozed);
  settleOverride(overrideId, problem === null);
  if (problem !== null) {
    showToast({ title: "Couldn't bring it back", description: problem, tone: "error" });
    return;
  }
  dropConversations(conversationIds, isSnoozedSource);
}

/** Cancels follow-up reminders or snoozes completely so they leave Snoozed without returning to Inbox. */
export async function cancelSnoozes(rows: ReadonlyArray<ConversationSummary>) {
  const snoozed = rows.filter((row) => isHeldBack(stateOf(row.snooze)));
  if (snoozed.length === 0) return;
  const conversationIds = new Set(snoozed.map((row) => row.conversationId));
  const source = listSourceFromKey(appAtomRegistry.get(currentListKeyAtom));
  if (isSnoozedSource(source)) stepPastRows(conversationIds);
  const problem = await clearSnoozeHold(snoozed);
  if (problem !== null) {
    showToast({ title: "Couldn't cancel reminder", description: problem, tone: "error" });
    return;
  }
  dropConversations(conversationIds, isSnoozedSource);
  showToast({ title: snoozed.length === 1 ? "Reminder cancelled" : "Reminders cancelled" });
}

/** Whether every one of these conversations is snoozed, so they can go back to the inbox. */
export function areSnoozed(rows: ReadonlyArray<ConversationSummary>): boolean {
  return rows.length > 0 && rows.every((row) => isHeldBack(stateOf(row.snooze)));
}
