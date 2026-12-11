import {
  MAIL_METHODS,
  MAX_ACTION_MESSAGES,
  MailControllerUnavailableError,
  type AccountId,
  type ConversationId,
  type ConversationSummary,
  type MailControllerUnavailableReason,
  type MailboxId,
  type MessageAction,
  type MessageActionOutcome,
  type MessageSummary,
} from "@maildust/contracts";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { mailboxName } from "../lib/mailboxOrder";
import { pluralize } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { refreshAllLists } from "./lists";
import { failureOf } from "./loadable";
import { findMailboxByRole, inboxUnread, mailboxes, scopeCounts } from "./mailData";
import {
  type NeededMailbox,
  accountsMissing,
  accountsNamed,
  missingMailboxSentence,
} from "./missingMailboxes";
import {
  isMoveAction,
  type PendingAction,
  type PendingDestination,
  pendingActionsAtom,
} from "./pending";
import { refreshReaderForChange } from "./reader";
import { type ScopeKey, currentScopeAtom, refInScope } from "./scopes";

const CONFIRMED_RETENTION_MILLIS = 60_000;
const isControllerUnavailable = Schema.is(MailControllerUnavailableError);

/** Why Mail last refused to act, until an action goes through again. */
export const controllerProblemAtom = Atom.make<MailControllerUnavailableReason | null>(null).pipe(
  Atom.keepAlive,
);

interface UndoEntry {
  readonly label: string;
  readonly run: () => void;
}

const MAX_UNDO_STEPS = 20;

/**
 * What Z takes back, newest last: moves, discarded drafts and sends still inside their undo
 * window. Pressing Z again goes one more step back.
 */
export const undoStackAtom = Atom.make<ReadonlyArray<UndoEntry>>([]).pipe(Atom.keepAlive);

export function setUndo(entry: UndoEntry) {
  appAtomRegistry.update(undoStackAtom, (stack) => [...stack, entry].slice(-MAX_UNDO_STEPS));
}

/** Forgets an undo that no longer applies. */
export function clearUndo(run: () => void) {
  appAtomRegistry.update(undoStackAtom, (stack) => stack.filter((entry) => entry.run !== run));
}

let nextPendingId = 1;

function addPending(entry: PendingAction) {
  appAtomRegistry.update(pendingActionsAtom, (current) => [...current, entry]);
}

function replacePending(id: number, next: PendingAction | null) {
  const now = Date.now();
  appAtomRegistry.update(pendingActionsAtom, (current) => {
    const kept = current.filter(
      (entry) =>
        entry.id !== id &&
        (entry.confirmedAt === null || now - entry.confirmedAt < CONFIRMED_RETENTION_MILLIS),
    );
    return next === null ? kept : [...kept, next];
  });
}

function resolveDestination(
  action: MessageAction,
  target: MessageSummary,
): PendingDestination | null {
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  if (action._tag === "move") {
    const mailbox = all.find((candidate) => candidate.id === action.mailboxId);
    return mailbox === undefined ? null : { id: mailbox.id, role: mailbox.role };
  }
  if (action._tag === "archive" || action._tag === "trash") {
    const mailbox = findMailboxByRole(all, target.accountId, action._tag);
    return mailbox === undefined ? null : { id: mailbox.id, role: mailbox.role };
  }
  return null;
}

function resolveDestinations(
  action: MessageAction,
  targets: ReadonlyArray<MessageSummary>,
): ReadonlyMap<AccountId, PendingDestination> {
  const destinations = new Map<AccountId, PendingDestination>();
  for (const target of targets) {
    if (destinations.has(target.accountId)) continue;
    const resolved = resolveDestination(action, target);
    if (resolved !== null) destinations.set(target.accountId, resolved);
  }
  return destinations;
}

function failureTitle(action: MessageAction, count: number): string {
  const messages = pluralize(count, "message");
  switch (action._tag) {
    case "markRead":
      return `Couldn't mark ${messages} as read`;
    case "markUnread":
      return `Couldn't mark ${messages} as unread`;
    case "flag":
      return `Couldn't flag ${messages}`;
    case "unflag":
      return `Couldn't unflag ${messages}`;
    case "archive":
      return `Couldn't settle ${messages}`;
    case "trash":
      return `Couldn't move ${messages} to Trash`;
    case "move":
      return `Couldn't move ${messages}`;
  }
}

/** The mailbox each account must have for this action, when it needs one of its own. */
function neededMailbox(action: MessageAction): NeededMailbox | null {
  if (action._tag === "archive") return "archive";
  if (action._tag === "trash") return "trash";
  return null;
}

/** The title for an action an account cannot carry out at all. */
function cannotTitle(needed: NeededMailbox): string {
  if (needed === "archive") return "Couldn't settle";
  if (needed === "trash") return "Couldn't delete";
  return "Couldn't move to Junk";
}

interface ChunkedResult {
  /** Mail's answer for each target of the batches that went through, in target order. */
  readonly outcomes: ReadonlyArray<MessageActionOutcome>;
  /** Why a batch was refused. The batches after it were not sent. */
  readonly failure: unknown;
}

async function sendInChunks(
  action: MessageAction,
  targets: ReadonlyArray<MessageSummary>,
  scopeKey: ScopeKey,
  onProgress: ((done: number, total: number) => void) | undefined,
  onlyFromInbox: boolean,
): Promise<ChunkedResult> {
  const outcomes: Array<MessageActionOutcome> = [];
  for (let start = 0; start < targets.length; start += MAX_ACTION_MESSAGES) {
    const chunk = targets.slice(start, start + MAX_ACTION_MESSAGES);
    const exit = await runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.messagesAct]({
          action,
          messages: chunk.map((message) => refInScope(message, scopeKey)),
          ...(onlyFromInbox ? { onlyFromInbox } : {}),
        }),
      ),
    );
    if (Exit.isFailure(exit)) return { outcomes, failure: failureOf(exit) };
    outcomes.push(...exit.value.outcomes);
    onProgress?.(outcomes.length, targets.length);
  }
  return { outcomes, failure: null };
}

function reportFailure(action: MessageAction, count: number, error: unknown) {
  const title = failureTitle(action, count);
  if (isControllerUnavailable(error)) {
    const alreadyShown = appAtomRegistry.get(controllerProblemAtom) === error.reason;
    appAtomRegistry.set(controllerProblemAtom, error.reason);
    if (!alreadyShown) showToast({ title, description: error.message, tone: "error" });
    return;
  }
  const description = error instanceof Error ? error.message : "Mail did not accept the change.";
  showToast({ title, description, tone: "error" });
}

/**
 * Where Undo puts a message back: the mailbox it was acted on in. A Gmail message is stored in
 * All Mail, so its home is the label it was seen in, or its Inbox label.
 */
function homeMailbox(message: MessageSummary, scopeKey: ScopeKey): MailboxId {
  const fromScope = refInScope(message, scopeKey).mailboxId;
  if (fromScope !== message.mailboxId) return fromScope;
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  const inboxLabel = message.labels.find(
    (labelId) => all.find((mailbox) => mailbox.id === labelId)?.role === "inbox",
  );
  return inboxLabel ?? message.mailboxId;
}

function undoLabel(action: MessageAction, count: number): string {
  const messages = pluralize(count, "message");
  if (action._tag === "archive") return `Settled ${messages}`;
  if (action._tag === "trash") return `Moved ${messages} to Trash`;
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  const target =
    action._tag === "move" ? all.find((mailbox) => mailbox.id === action.mailboxId) : undefined;
  if (target === undefined) return `Moved ${messages}`;
  return `Moved ${messages} to ${mailboxName(target)}`;
}

/**
 * Moves that put mail back, one after the other: a step finishes before the step before it
 * starts, so two steps that touched the same message never cross.
 */
let movesBack: Promise<void> = Promise.resolve();

/** Puts back what an action moved, when undone. */
export type MoveBack = () => Promise<void>;

/** What an action Mail answered did: how many messages it confirmed, and how to put them back. */
export interface Collected {
  readonly applied: number;
  readonly moveBack: MoveBack | null;
}

const NOTHING_COLLECTED: Collected = { applied: 0, moveBack: null };

/** Runs a step that puts mail back after the steps already putting mail back. */
export function queueMoveBack(moveBack: MoveBack) {
  movesBack = movesBack.then(moveBack).catch(() => undefined);
}

function moveBackFor(
  targets: ReadonlyArray<MessageSummary>,
  outcomes: ReadonlyArray<MessageActionOutcome>,
  scopeKey: ScopeKey,
  sourceRows: ReadonlyArray<ConversationSummary>,
): MoveBack | null {
  const movedBack: Array<{ readonly home: MailboxId; readonly now: MessageSummary }> = [];
  outcomes.forEach((outcome, index) => {
    const original = targets[index];
    if (outcome._tag !== "applied" || outcome.message === null || original === undefined) return;
    const home = homeMailbox(original, scopeKey);
    if (outcome.message.mailboxId === home || outcome.message.labels.includes(home)) return;
    movedBack.push({ home, now: outcome.message });
  });
  if (movedBack.length === 0) return null;
  const rowsByConversation = new Map(sourceRows.map((row) => [row.conversationId, row]));
  return async () => {
    const byHome = new Map<MailboxId, Array<MessageSummary>>();
    for (const entry of movedBack) {
      const group = byHome.get(entry.home) ?? [];
      group.push(entry.now);
      byHome.set(entry.home, group);
    }
    await Promise.all(
      [...byHome].map(([mailboxId, group]) => {
        const groupRows = [
          ...new Map(
            group.flatMap((message) => {
              const row = rowsByConversation.get(message.conversationId);
              return row === undefined ? [] : [[row.conversationId, row] as const];
            }),
          ).values(),
        ];
        return actOnMessages({ _tag: "move", mailboxId }, group, { quiet: true, rows: groupRows });
      }),
    );
  };
}

function offerUndo(
  action: MessageAction,
  targets: ReadonlyArray<MessageSummary>,
  outcomes: ReadonlyArray<MessageActionOutcome>,
  scopeKey: ScopeKey,
  sourceRows: ReadonlyArray<ConversationSummary>,
  labelOverride: string | undefined,
) {
  if (!isMoveAction(action)) return;
  const appliedCount = outcomes.filter((outcome) => outcome._tag === "applied").length;
  if (appliedCount === 0) return;
  const label = labelOverride ?? undoLabel(action, appliedCount);
  const moveBack = moveBackFor(targets, outcomes, scopeKey, sourceRows);
  if (moveBack === null) {
    showToast({ title: label });
    return;
  }
  const run = () => {
    clearUndo(run);
    queueMoveBack(moveBack);
  };
  setUndo({ label, run });
  showToast({ title: label, action: { label: "Undo", run }, id: "undo" });
}

interface LeftBehind {
  readonly home: MailboxId;
  readonly now: MessageSummary;
}

/** Messages a failed action left somewhere other than where they were, such as Trash. */
function leftBehindBy(
  targets: ReadonlyArray<MessageSummary>,
  outcomes: ReadonlyArray<MessageActionOutcome>,
  scopeKey: ScopeKey,
): ReadonlyArray<LeftBehind> {
  const leftBehind: Array<LeftBehind> = [];
  outcomes.forEach((outcome, index) => {
    const original = targets[index];
    if (outcome._tag !== "failed" || outcome.message === undefined || original === undefined) {
      return;
    }
    leftBehind.push({ home: homeMailbox(original, scopeKey), now: outcome.message });
  });
  return leftBehind;
}

function leftBehindDescription(leftBehind: ReadonlyArray<LeftBehind>): string {
  const all = appAtomRegistry.get(mailboxes.atom).value ?? [];
  const firstMailboxId = leftBehind[0]?.now.mailboxId;
  const where = all.find((mailbox) => mailbox.id === firstMailboxId);
  const place = where === undefined ? "another mailbox" : mailboxName(where);
  if (leftBehind.length === 1) return `The message was left in ${place}.`;
  return `${pluralize(leftBehind.length, "message")} were left in ${place}.`;
}

function putBack(leftBehind: ReadonlyArray<LeftBehind>) {
  const byHome = new Map<MailboxId, Array<MessageSummary>>();
  for (const entry of leftBehind) {
    const group = byHome.get(entry.home) ?? [];
    group.push(entry.now);
    byHome.set(entry.home, group);
  }
  for (const [mailboxId, group] of byHome) {
    void actOnMessages({ _tag: "move", mailboxId }, group, { quiet: true });
  }
}

interface ActOptions {
  readonly quiet?: boolean;
  readonly label?: string;
  readonly onProgress?: (done: number, total: number) => void;
  readonly scopeKey?: ScopeKey;
  readonly collectUndo?: boolean;
  readonly onlyFromInbox?: boolean;
  readonly rows?: ReadonlyArray<ConversationSummary>;
}

/**
 * Applies an action to messages at once and sends it to Mail. Mail's answer replaces the
 * optimistic state; whatever Mail refused rolls back. Mail from an account that has no mailbox
 * for the action, and cannot be given one, is not sent: a sentence names the account at once.
 */
export async function actOnMessages(
  action: MessageAction,
  allTargets: ReadonlyArray<MessageSummary>,
  options: {
    readonly quiet?: boolean;
    readonly label?: string;
    /** Called after each batch Mail finishes, for a long action to show how far it is. */
    readonly onProgress?: (done: number, total: number) => void;
    /** The place or mailbox the messages were seen in, when it is not the one on screen. */
    readonly scopeKey?: ScopeKey;
    /**
     * Hands back how many messages Mail confirmed and the step that puts them back instead of
     * offering Undo, for an action that is undone together with others.
     */
    readonly collectUndo?: boolean;
    /** Leaves alone, uncounted, any message Mail finds outside an inbox when it acts. */
    readonly onlyFromInbox?: boolean;
    /** The conversations being acted on, so destination lists can show them at once. */
    readonly rows?: ReadonlyArray<ConversationSummary>;
  } = {},
): Promise<Collected> {
  const needed = neededMailbox(action);
  let possibleTargets = allTargets;
  if (needed !== null) {
    const missing = accountsMissing(
      needed,
      allTargets.map((target) => target.accountId),
    );
    if (missing.length > 0) {
      showToast({
        title: cannotTitle(needed),
        description: missingMailboxSentence(needed, missing),
        tone: "error",
      });
      const missingIds = new Set(missing.map((account) => account.id));
      possibleTargets = allTargets.filter((target) => !missingIds.has(target.accountId));
    }
  }
  return actOnPossible(action, possibleTargets, options);
}

async function actOnPossible(
  action: MessageAction,
  allTargets: ReadonlyArray<MessageSummary>,
  options: ActOptions,
): Promise<Collected> {
  if (allTargets.length === 0) return NOTHING_COLLECTED;
  const id = nextPendingId++;
  const actedAt = Date.now();
  const destinations = resolveDestinations(action, allTargets);
  const targetConversationIds = new Set<ConversationId>(
    allTargets.map((target) => target.conversationId),
  );
  const rows = (options.rows ?? []).filter((row) => targetConversationIds.has(row.conversationId));
  const entry: PendingAction = {
    id,
    action,
    actedAt,
    targets: allTargets,
    targetIds: new Set(allTargets.map((target) => target.id)),
    rows,
    conversationIds: targetConversationIds,
    destinations,
    confirmedAt: null,
  };
  addPending(entry);
  const scopeKey = options.scopeKey ?? appAtomRegistry.get(currentScopeAtom);
  const { outcomes, failure } = await sendInChunks(
    action,
    allTargets,
    scopeKey,
    options.onProgress,
    options.onlyFromInbox === true,
  );
  if (failure !== null) {
    reportFailure(action, allTargets.length - outcomes.length, failure);
  }
  if (outcomes.length === 0) {
    replacePending(id, null);
    return NOTHING_COLLECTED;
  }
  const targets = allTargets.slice(0, outcomes.length);
  const appliedIds = new Set<string>();
  const failedReasons: Array<string> = [];
  for (const outcome of outcomes) {
    if (outcome._tag === "applied") appliedIds.add(outcome.ref.id);
    else failedReasons.push(outcome.reason);
  }
  if (failure === null) appAtomRegistry.set(controllerProblemAtom, null);
  if (appliedIds.size === 0) {
    replacePending(id, null);
  } else {
    const appliedTargets = targets.filter((target) => appliedIds.has(target.id));
    const appliedConversations = new Set<ConversationId>(
      appliedTargets.map((target) => target.conversationId),
    );
    replacePending(id, {
      ...entry,
      targets: appliedTargets,
      targetIds: new Set(appliedTargets.map((target) => target.id)),
      rows: entry.rows.filter((row) => appliedConversations.has(row.conversationId)),
      conversationIds: appliedConversations,
      confirmedAt: Date.now(),
    });
  }
  void mailboxes.refresh();
  void scopeCounts.refresh();
  void inboxUnread.refresh();
  refreshAllLists();
  refreshReaderForChange({
    _tag: "changed",
    sequence: 0,
    accountsChanged: false,
    mailboxIds: [],
    messageIds: targets.map((target) => target.id),
    removedMessageIds: [],
    messageKeys: targets.map((target) => target.key),
  });
  const leftBehind = leftBehindBy(targets, outcomes, scopeKey);
  const needed = neededMailbox(action);
  const reportedReasons =
    options.onlyFromInbox === true
      ? failedReasons.filter((reason) => reason !== "notFound")
      : failedReasons;
  const noMailbox = outcomes.flatMap((outcome, index) => {
    const target = targets[index];
    return outcome._tag === "failed" && outcome.reason === "noMailbox" && target !== undefined
      ? [target.accountId]
      : [];
  });
  if (needed !== null && noMailbox.length > 0) {
    showToast({
      title: cannotTitle(needed),
      description: missingMailboxSentence(needed, accountsNamed(noMailbox)),
      tone: "error",
    });
  } else if (leftBehind.length > 0) {
    showToast({
      title: failureTitle(action, failedReasons.length),
      description: leftBehindDescription(leftBehind),
      tone: "error",
      action: { label: "Put back", run: () => putBack(leftBehind) },
    });
  } else if (reportedReasons.length > 0) {
    showToast({
      title: failureTitle(action, reportedReasons.length),
      description: reportedReasons.includes("notFound")
        ? "Some messages are no longer in that mailbox."
        : "Mail did not accept the change.",
      tone: "error",
    });
  }
  const collected: Collected = {
    applied: appliedIds.size,
    moveBack: options.collectUndo === true ? moveBackFor(targets, outcomes, scopeKey, rows) : null,
  };
  if (options.quiet || options.collectUndo === true) return collected;
  const allApplied = failure === null && failedReasons.length === 0;
  const label = allApplied ? options.label : undefined;
  offerUndo(action, targets, outcomes, scopeKey, rows, label);
  return collected;
}

export function undoLastAction() {
  const last = appAtomRegistry.get(undoStackAtom).at(-1);
  if (last === undefined) return;
  clearUndo(last.run);
  last.run();
}
