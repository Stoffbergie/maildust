import type {
  ConversationMember,
  ConversationSummary,
  Mailbox,
  MailboxId,
  MailboxRole,
  MessageAction,
  MessageId,
  MessageSummary,
} from "@maildust/contracts";
import { listOf, placementOf } from "@maildust/shared/placement";
import { Atom } from "effect/reactivity";

import { isInboxSource } from "./inboxOrder";
import { type ListSource, locationOf } from "./scopes";

/**
 * An action sent to Mail and not yet seen in a fresh read. It is applied over every read that
 * started before Mail confirmed it, so the click shows at once and never flickers back.
 */
export interface PendingAction {
  readonly id: number;
  readonly action: MessageAction;
  /** The messages as they looked when the action was taken. */
  readonly targets: ReadonlyArray<MessageSummary>;
  readonly targetIds: ReadonlySet<MessageId>;
  readonly destination: { readonly id: MailboxId; readonly role: MailboxRole } | null;
  readonly confirmedAt: number | null;
}

export const pendingActionsAtom = Atom.make<ReadonlyArray<PendingAction>>([]).pipe(Atom.keepAlive);

export function isMoveAction(action: MessageAction): boolean {
  return action._tag === "archive" || action._tag === "trash" || action._tag === "move";
}

function isActiveFor(pending: PendingAction, readStartedAt: number): boolean {
  return pending.confirmedAt === null || pending.confirmedAt > readStartedAt;
}

/** Whether a settle still on its way for a read started at `readStartedAt` takes any of the row's messages. */
export function isBeingSettled(
  row: ConversationSummary,
  pending: ReadonlyArray<PendingAction>,
  readStartedAt: number,
): boolean {
  return pending.some(
    (entry) =>
      entry.action._tag === "archive" &&
      isActiveFor(entry, readStartedAt) &&
      row.members.some((member) => entry.targetIds.has(member.id)),
  );
}

export function patchSummary<A extends Pick<MessageSummary, "isRead" | "isFlagged">>(
  summary: A,
  action: MessageAction,
): A {
  switch (action._tag) {
    case "markRead":
      return summary.isRead ? summary : { ...summary, isRead: true };
    case "markUnread":
      return summary.isRead ? { ...summary, isRead: false } : summary;
    case "flag":
      return summary.isFlagged ? summary : { ...summary, isFlagged: true };
    case "unflag":
      return summary.isFlagged ? { ...summary, isFlagged: false } : summary;
    default:
      return summary;
  }
}

/** Whether a row is flagged once the flag changes still on their way are laid over it. */
function isFlaggedAfter(row: ConversationSummary, active: ReadonlyArray<PendingAction>): boolean {
  let flagged = row.isFlagged;
  for (const entry of active) {
    if (!row.members.some((member) => entry.targetIds.has(member.id))) continue;
    if (entry.action._tag === "flag") flagged = true;
    if (entry.action._tag === "unflag") flagged = false;
  }
  return flagged;
}

function removesFromList(pending: PendingAction, source: ListSource, flagged: boolean): boolean {
  if (!isMoveAction(pending.action)) return false;
  if (pending.action._tag === "archive" && flagged && isInboxSource(source)) return false;
  const isTrash = pending.action._tag === "trash";
  const leavesForTrash =
    pending.destination?.role === "trash" || pending.destination?.role === "junk";
  if (source._tag === "search") return isTrash;
  const location = locationOf(source.scopeKey);
  if (
    pending.action._tag === "archive" &&
    location._tag === "place" &&
    location.place === "archive"
  ) {
    return false;
  }
  if (
    location._tag === "mailbox" &&
    pending.destination !== null &&
    pending.destination.id === location.mailboxId
  ) {
    return false;
  }
  const keepsMovedMail =
    location._tag === "place" && (location.place === "flagged" || location.place === "unread");
  if (keepsMovedMail) return isTrash || leavesForTrash;
  return true;
}

function patchMembers(
  row: ConversationSummary,
  active: ReadonlyArray<PendingAction>,
  source: ListSource,
): ConversationSummary | null {
  let changed = false;
  let latest = row.latest;
  const flagged = isFlaggedAfter(row, active);
  const members: Array<ConversationMember> = [];
  for (const member of row.members) {
    let current = member;
    let removed = false;
    for (const entry of active) {
      if (!entry.targetIds.has(member.id)) continue;
      if (removesFromList(entry, source, flagged)) {
        removed = true;
        break;
      }
      current = patchSummary(current, entry.action);
      if (member.id === row.latest.id) latest = patchSummary(latest, entry.action);
    }
    if (removed || current !== member) changed = true;
    if (!removed) members.push(current);
  }
  if (!changed) return row;
  const removedCount = row.members.length - members.length;
  const remaining = row.messageCount - removedCount;
  if (members.length === 0 && remaining <= 0) return null;
  if (members.length === 0) return row;
  return {
    ...row,
    latest,
    messageCount: remaining,
    unreadCount: members.filter((member) => !member.isRead).length,
    isFlagged: members.some((member) => member.isFlagged),
    members,
  };
}

/**
 * The rows as they should look now: a conversation whose every message in the list was moved
 * away is gone, and read and flag changes show on its messages and counts.
 */
export function applyPendingToRows(
  rows: ReadonlyArray<ConversationSummary>,
  pending: ReadonlyArray<PendingAction>,
  source: ListSource,
  readStartedAt: number,
): ReadonlyArray<ConversationSummary> {
  const active = pending.filter((entry) => isActiveFor(entry, readStartedAt));
  if (active.length === 0) return rows;
  let changed = false;
  const visible: Array<ConversationSummary> = [];
  for (const row of rows) {
    const next = patchMembers(row, active, source);
    if (next !== row) changed = true;
    if (next !== null) visible.push(next);
  }
  return changed ? visible : rows;
}

export function applyPendingToSummary(
  summary: MessageSummary,
  pending: ReadonlyArray<PendingAction>,
  readStartedAt: number,
): MessageSummary {
  let current = summary;
  for (const entry of pending) {
    if (!entry.targetIds.has(summary.id) || !isActiveFor(entry, readStartedAt)) continue;
    current = patchSummary(current, entry.action);
  }
  return current;
}

interface CountDelta {
  unread: number;
  total: number;
}

function addDelta(
  deltas: Map<MailboxId, CountDelta>,
  mailboxId: MailboxId,
  unread: number,
  total: number,
) {
  const existing = deltas.get(mailboxId) ?? { unread: 0, total: 0 };
  existing.unread += unread;
  existing.total += total;
  deltas.set(mailboxId, existing);
}

export function applyPendingToMailboxes(
  mailboxes: ReadonlyArray<Mailbox>,
  pending: ReadonlyArray<PendingAction>,
  readStartedAt: number,
): ReadonlyArray<Mailbox> {
  const active = pending.filter((entry) => isActiveFor(entry, readStartedAt));
  if (active.length === 0) return mailboxes;
  const deltas = new Map<MailboxId, CountDelta>();
  for (const entry of active) {
    for (const target of entry.targets) {
      const homes = [target.mailboxId, ...target.labels];
      switch (entry.action._tag) {
        case "markRead":
          if (!target.isRead) for (const home of homes) addDelta(deltas, home, -1, 0);
          break;
        case "markUnread":
          if (target.isRead) for (const home of homes) addDelta(deltas, home, 1, 0);
          break;
        case "archive":
        case "trash":
        case "move": {
          const unread = target.isRead ? 0 : 1;
          addDelta(deltas, target.mailboxId, -unread, -1);
          if (entry.destination !== null) addDelta(deltas, entry.destination.id, unread, 1);
          break;
        }
        default:
          break;
      }
    }
  }
  if (deltas.size === 0) return mailboxes;
  return mailboxes.map((mailbox) => {
    const delta = deltas.get(mailbox.id);
    if (delta === undefined) return mailbox;
    return {
      ...mailbox,
      unreadCount: Math.max(0, mailbox.unreadCount + delta.unread),
      totalCount: Math.max(0, mailbox.totalCount + delta.total),
    };
  });
}

/** Whether a move takes a conversation out of the inbox: settling a flagged one keeps it there. */
function leavesInbox(action: MessageAction, flagged: boolean): boolean {
  if (action._tag !== "archive") return true;
  return listOf(placementOf({ mail: "archiveOnly", state: "none", flagged })) !== "inbox";
}

/**
 * How many conversations moves still on their way take out of the inbox, counted once each, for
 * reads that started before Mail confirmed them.
 */
export function movedOutOfInbox(
  pending: ReadonlyArray<PendingAction>,
  mailboxes: ReadonlyArray<Mailbox>,
  readStartedAt: number,
): number {
  const inboxIds = new Set(
    mailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  const conversations = new Set<string>();
  for (const entry of pending) {
    if (!isMoveAction(entry.action) || !isActiveFor(entry, readStartedAt)) continue;
    if (entry.destination?.role === "inbox") continue;
    const flagged = new Set(
      entry.targets.filter((target) => target.isFlagged).map((target) => target.conversationId),
    );
    for (const target of entry.targets) {
      const wasInInbox =
        inboxIds.has(target.mailboxId) || target.labels.some((label) => inboxIds.has(label));
      const leaves = leavesInbox(entry.action, flagged.has(target.conversationId));
      if (wasInInbox && leaves) conversations.add(target.conversationId);
    }
  }
  return conversations.size;
}
