import type {
  AccountId,
  ConversationId,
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
import { isNewer } from "./rowOrder";
import { factsOfRow } from "./rowPlacement";
import { type ListSource, locationOf } from "./scopes";

/** How long a confirmed move stays active as a fallback while Mail's store catches up. */
const MOVE_FALLBACK_MILLIS = 15_000;
/** How long a confirmed read or flag toggle stays active as a fallback. */
const STATE_FALLBACK_MILLIS = 3_000;

export interface PendingDestination {
  readonly id: MailboxId;
  readonly role: MailboxRole;
}

/**
 * An action sent to Mail and not yet seen in a fresh read. It is applied over reads that started
 * before Mail confirmed it, and kept briefly as a client-side fallback for row placement while
 * Mail's index finishes catching up, so moves and toggles show at once everywhere without flicker.
 */
export interface PendingAction {
  readonly id: number;
  readonly action: MessageAction;
  readonly actedAt: number;
  /** The messages as they looked when the action was taken. */
  readonly targets: ReadonlyArray<MessageSummary>;
  readonly targetIds: ReadonlySet<MessageId>;
  /** The conversations as they looked when the action was taken, for instant destination views. */
  readonly rows: ReadonlyArray<ConversationSummary>;
  readonly conversationIds: ReadonlySet<ConversationId>;
  readonly destinations: ReadonlyMap<AccountId, PendingDestination>;
  readonly confirmedAt: number | null;
}

export const pendingActionsAtom = Atom.make<ReadonlyArray<PendingAction>>([]).pipe(Atom.keepAlive);

export function isMoveAction(action: MessageAction): boolean {
  return action._tag === "archive" || action._tag === "trash" || action._tag === "move";
}

function isCountActiveFor(pending: PendingAction, readStartedAt: number): boolean {
  return pending.confirmedAt === null || pending.confirmedAt > readStartedAt;
}

function isRowActiveFor(pending: PendingAction, readStartedAt: number): boolean {
  if (pending.confirmedAt === null || pending.confirmedAt > readStartedAt) return true;
  const grace = isMoveAction(pending.action) ? MOVE_FALLBACK_MILLIS : STATE_FALLBACK_MILLIS;
  return readStartedAt - pending.confirmedAt < grace;
}

function destinationFor(entry: PendingAction, accountId: AccountId): PendingDestination | null {
  return entry.destinations.get(accountId) ?? null;
}

function latestMoveMap(
  active: ReadonlyArray<PendingAction>,
): ReadonlyMap<ConversationId, PendingAction> {
  const latest = new Map<ConversationId, PendingAction>();
  for (const entry of active) {
    if (!isMoveAction(entry.action)) continue;
    for (const conversationId of entry.conversationIds) {
      latest.set(conversationId, entry);
    }
  }
  return latest;
}

/** Whether a settle still on its way for a read started at `readStartedAt` takes any of the row's messages. */
export function isBeingSettled(
  row: ConversationSummary,
  pending: ReadonlyArray<PendingAction>,
  readStartedAt: number,
): boolean {
  const active = pending.filter((entry) => isRowActiveFor(entry, readStartedAt));
  const latestMove = latestMoveMap(active).get(row.conversationId);
  if (latestMove === undefined || latestMove.action._tag !== "archive") return false;
  return row.members.some((member) => latestMove.targetIds.has(member.id));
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

function removesFromList(
  pending: PendingAction,
  accountId: AccountId,
  source: ListSource,
  flagged: boolean,
): boolean {
  if (!isMoveAction(pending.action)) return false;
  if (pending.action._tag === "archive" && flagged && isInboxSource(source)) return false;
  const dest = destinationFor(pending, accountId);
  const isTrash = pending.action._tag === "trash";
  const leavesForTrash = dest?.role === "trash" || dest?.role === "junk";
  if (source._tag === "search") return isTrash;
  const location = locationOf(source.scopeKey);
  if (
    pending.action._tag === "archive" &&
    location._tag === "place" &&
    location.place === "archive"
  ) {
    return false;
  }
  if (isTrash && location._tag === "place" && location.place === "trash") {
    return false;
  }
  if (
    pending.action._tag === "move" &&
    location._tag === "place" &&
    dest !== null &&
    dest.role === location.place
  ) {
    return false;
  }
  if (location._tag === "mailbox" && dest !== null && dest.id === location.mailboxId) {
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
  latestMoves: ReadonlyMap<ConversationId, PendingAction>,
  source: ListSource,
): ConversationSummary | null {
  let changed = false;
  let latest = row.latest;
  const flagged = isFlaggedAfter(row, active);
  const latestMove = latestMoves.get(row.conversationId);
  const members: Array<ConversationMember> = [];
  for (const member of row.members) {
    let current = member;
    let removed = false;
    for (const entry of active) {
      if (!entry.targetIds.has(member.id)) continue;
      if (isMoveAction(entry.action)) {
        if (latestMove !== undefined && latestMove.id !== entry.id) continue;
        if (removesFromList(entry, row.latest.accountId, source, flagged)) {
          removed = true;
          break;
        }
        continue;
      }
      current = patchSummary(current, entry.action);
      if (member.id === row.latest.id) latest = patchSummary(latest, entry.action);
    }
    if (removed || current !== member) changed = true;
    if (!removed) members.push(current);
  }
  let nextRow: ConversationSummary | null = row;
  if (changed) {
    const remaining = row.messageCount - (row.members.length - members.length);
    if (members.length === 0 && remaining <= 0) {
      nextRow = null;
    } else if (members.length > 0) {
      nextRow = {
        ...row,
        latest,
        messageCount: remaining,
        unreadCount: members.filter((member) => !member.isRead).length,
        isFlagged: members.some((member) => member.isFlagged),
        members,
      };
    }
  }
  if (nextRow === null) return null;
  if (source._tag === "scope") {
    const location = locationOf(source.scopeKey);
    if (location._tag === "place" && location.place === "flagged" && !nextRow.isFlagged) {
      return null;
    }
    if (location._tag === "place" && location.place === "unread" && nextRow.unreadCount === 0) {
      return null;
    }
  }
  return nextRow;
}

function matchesAccountScope(row: ConversationSummary, accountId: AccountId | null): boolean {
  if (accountId === null) return true;
  return row.latest.accountId === accountId;
}

function isExcludedFromInboxFlag(
  row: ConversationSummary,
  allMailboxes: ReadonlyArray<Mailbox>,
): boolean {
  if (allMailboxes.length === 0) return false;
  const roleOf = new Map(allMailboxes.map((mailbox) => [mailbox.id, mailbox.role]));
  return row.members.every((member) => {
    const role = roleOf.get(member.mailboxId);
    return role === "trash" || role === "junk" || role === "drafts";
  });
}

function projectRowForActions(
  baseRow: ConversationSummary,
  entries: ReadonlyArray<PendingAction>,
  latestMove: PendingAction | undefined,
): ConversationSummary {
  let latest = baseRow.latest;
  const members = baseRow.members.map((member) => {
    let current = member;
    for (const entry of entries) {
      if (isMoveAction(entry.action)) continue;
      if (!entry.targetIds.has(member.id)) continue;
      current = patchSummary(current, entry.action);
    }
    if (latestMove !== undefined) {
      const dest = destinationFor(latestMove, baseRow.latest.accountId);
      if (dest !== null) {
        current = {
          ...current,
          mailboxId: dest.id,
          labels: dest.role === "inbox" ? [dest.id] : [],
        };
      }
    }
    if (member.id === latest.id) {
      latest = {
        ...latest,
        isRead: current.isRead,
        isFlagged: current.isFlagged,
        mailboxId: current.mailboxId,
        labels: current.labels,
      };
    }
    return current;
  });
  return {
    ...baseRow,
    latest,
    unreadCount: members.filter((member) => !member.isRead).length,
    isFlagged: members.some((member) => member.isFlagged),
    members,
  };
}

function stripTransientFields(row: ConversationSummary): ConversationSummary {
  const { snooze: _snooze, settledAt: _settledAt, ...rest } = row;
  return rest;
}

function mergeInsertedRows(
  visible: ReadonlyArray<ConversationSummary>,
  inserted: ReadonlyArray<ConversationSummary>,
  isInbox: boolean,
): ReadonlyArray<ConversationSummary> {
  if (inserted.length === 0) return visible;
  if (isInbox) return [...inserted, ...visible];
  const merged = [...visible];
  for (const row of inserted) {
    const index = merged.findIndex((existing) => isNewer(row, existing));
    if (index === -1) merged.push(row);
    else merged.splice(index, 0, row);
  }
  return merged;
}

function collectInsertedRows(
  existingIds: ReadonlySet<ConversationId>,
  active: ReadonlyArray<PendingAction>,
  latestMoves: ReadonlyMap<ConversationId, PendingAction>,
  source: ListSource,
  allMailboxes: ReadonlyArray<Mailbox>,
): ReadonlyArray<ConversationSummary> {
  if (source._tag !== "scope") return [];
  const location = locationOf(source.scopeKey);
  const byConversation = new Map<
    ConversationId,
    { row: ConversationSummary; entries: Array<PendingAction> }
  >();
  for (const entry of active) {
    for (const row of entry.rows) {
      if (existingIds.has(row.conversationId)) continue;
      const bucket = byConversation.get(row.conversationId);
      if (bucket === undefined) {
        byConversation.set(row.conversationId, { row, entries: [entry] });
      } else {
        bucket.row = row;
        bucket.entries.push(entry);
      }
    }
  }
  const inserted: Array<ConversationSummary> = [];
  for (const [conversationId, { row: baseRow, entries }] of byConversation) {
    if (location._tag === "place" && !matchesAccountScope(baseRow, location.accountId)) continue;
    const latestMove = latestMoves.get(conversationId);
    const projected = projectRowForActions(baseRow, entries, latestMove);
    const moveDest =
      latestMove === undefined ? null : destinationFor(latestMove, projected.latest.accountId);
    const movedToTrashOrJunk =
      latestMove !== undefined &&
      (latestMove.action._tag === "trash" ||
        moveDest?.role === "trash" ||
        moveDest?.role === "junk");

    if (location._tag === "mailbox") {
      if (latestMove !== undefined && moveDest !== null && moveDest.id === location.mailboxId) {
        inserted.push(stripTransientFields(projected));
      }
      continue;
    }

    switch (location.place) {
      case "archive": {
        const movedToArchive =
          latestMove !== undefined &&
          (latestMove.action._tag === "archive" || moveDest?.role === "archive");
        const unflaggedArchive =
          latestMove === undefined &&
          !projected.isFlagged &&
          entries.some((entry) => entry.action._tag === "unflag") &&
          factsOfRow(baseRow, false, "archiveOnly").mail === "archiveOnly";
        if ((movedToArchive && !projected.isFlagged) || unflaggedArchive) {
          const settledAt = new Date(
            latestMove?.actedAt ?? entries.at(-1)?.actedAt ?? Date.now(),
          ).toISOString();
          inserted.push({ ...stripTransientFields(projected), settledAt });
        }
        break;
      }
      case "trash": {
        if (
          latestMove !== undefined &&
          (latestMove.action._tag === "trash" || moveDest?.role === "trash")
        ) {
          inserted.push(stripTransientFields(projected));
        }
        break;
      }
      case "junk": {
        if (latestMove !== undefined && moveDest?.role === "junk") {
          inserted.push(stripTransientFields(projected));
        }
        break;
      }
      case "inbox": {
        const movedToInbox = latestMove !== undefined && moveDest?.role === "inbox";
        const flaggedIntoInbox =
          latestMove === undefined &&
          projected.isFlagged &&
          entries.some((entry) => entry.action._tag === "flag") &&
          !isExcludedFromInboxFlag(baseRow, allMailboxes);
        if (movedToInbox || flaggedIntoInbox) {
          inserted.push(stripTransientFields(projected));
        }
        break;
      }
      case "flagged": {
        if (
          !movedToTrashOrJunk &&
          projected.isFlagged &&
          entries.some((entry) => entry.action._tag === "flag")
        ) {
          inserted.push(stripTransientFields(projected));
        }
        break;
      }
      case "unread": {
        if (
          !movedToTrashOrJunk &&
          projected.unreadCount > 0 &&
          entries.some((entry) => entry.action._tag === "markUnread")
        ) {
          inserted.push(stripTransientFields(projected));
        }
        break;
      }
      default:
        break;
    }
  }
  return inserted;
}

/**
 * The rows as they should look now: conversations moved away are gone, conversations moved or
 * toggled into this list appear right away as a client-side fallback while Mail catches up, and
 * read and flag changes show on messages and counts.
 */
export function applyPendingToRows(
  rows: ReadonlyArray<ConversationSummary>,
  pending: ReadonlyArray<PendingAction>,
  source: ListSource,
  readStartedAt: number,
  allMailboxes: ReadonlyArray<Mailbox> = [],
): ReadonlyArray<ConversationSummary> {
  const active = pending.filter((entry) => isRowActiveFor(entry, readStartedAt));
  if (active.length === 0) return rows;
  const latestMoves = latestMoveMap(active);
  let changed = false;
  const visible: Array<ConversationSummary> = [];
  const existingIds = new Set<ConversationId>();
  for (const row of rows) {
    const next = patchMembers(row, active, latestMoves, source);
    if (next !== row) changed = true;
    if (next !== null) {
      visible.push(next);
      existingIds.add(next.conversationId);
    }
  }
  const inserted = collectInsertedRows(existingIds, active, latestMoves, source, allMailboxes);
  if (inserted.length > 0) {
    return mergeInsertedRows(visible, inserted, isInboxSource(source));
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
    if (!entry.targetIds.has(summary.id) || !isRowActiveFor(entry, readStartedAt)) continue;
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
  const active = pending.filter((entry) => isCountActiveFor(entry, readStartedAt));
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
          const dest = destinationFor(entry, target.accountId);
          if (dest !== null) addDelta(deltas, dest.id, unread, 1);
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
  const deltaByConversation = new Map<ConversationId, number>();
  for (const entry of pending) {
    if (!isMoveAction(entry.action) || !isCountActiveFor(entry, readStartedAt)) continue;
    const flagged = new Set(
      entry.targets.filter((target) => target.isFlagged).map((target) => target.conversationId),
    );
    const stepByConversation = new Map<ConversationId, number>();
    for (const target of entry.targets) {
      const dest = destinationFor(entry, target.accountId);
      const wasInInbox =
        inboxIds.has(target.mailboxId) || target.labels.some((label) => inboxIds.has(label));
      if (dest?.role === "inbox") {
        if (!wasInInbox) stepByConversation.set(target.conversationId, -1);
        continue;
      }
      const leaves = leavesInbox(entry.action, flagged.has(target.conversationId));
      if (wasInInbox && leaves) stepByConversation.set(target.conversationId, 1);
    }
    for (const [conversationId, step] of stepByConversation) {
      const next = Math.max(-1, Math.min(1, (deltaByConversation.get(conversationId) ?? 0) + step));
      deltaByConversation.set(conversationId, next);
    }
  }
  let net = 0;
  for (const delta of deltaByConversation.values()) net += delta;
  return net;
}
