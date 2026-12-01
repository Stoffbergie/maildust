import {
  MAIL_METHODS,
  type Address,
  type BlockedSender,
  type ConversationSummary,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { displayName } from "../lib/addresses";
import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { type MoveBack, actOnMessages, clearUndo, queueMoveBack, setUndo } from "./actions";
import { loadCorrespondents } from "./correspondents";
import { failureOf } from "./loadable";
import { accounts } from "./mailData";
import { type BlockableSender, type DeleteQuestion, ask, closeQuestion } from "./questions";
import { conversationFamily, conversationViewKey } from "./reader";
import { currentScopeAtom, memberSummary, refOf } from "./scopes";
import { actOnRows, currentListKeyAtom, stepPastRows, targetRows } from "./selection";
import { asSummary, conversationsEmptiedBy, findSenderMail } from "./sweep";

/** How long a delete waits for how often the owner wrote to the sender before it asks without. */
const HISTORY_WAIT_MILLIS = 400;

/** The blocked senders, most recently blocked first, as last read. */
export const blockedSendersAtom = Atom.make<ReadonlyArray<BlockedSender>>([]).pipe(Atom.keepAlive);

/** Reads the block list again, for the command palette. */
export async function refreshBlockedSenders() {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.blockedList]({})),
  );
  if (Exit.isSuccess(exit)) appAtomRegistry.set(blockedSendersAtom, exit.value.senders);
}

function ownAddresses(): ReadonlySet<string> {
  const everyAccount = appAtomRegistry.get(accounts.atom).value ?? [];
  return new Set(
    everyAccount.flatMap((account) =>
      account.identities.map((identity) => identity.address.toLowerCase()),
    ),
  );
}

/** Who else wrote in these conversations, leaving out the owner. */
function otherSenders(rows: ReadonlyArray<ConversationSummary>): ReadonlyArray<Address> {
  const own = ownAddresses();
  const byAddress = new Map<string, Address>();
  for (const row of rows) {
    for (const participant of row.participants) {
      const address = participant.address.toLowerCase();
      if (own.has(address) || byAddress.has(address)) continue;
      byAddress.set(address, participant);
    }
  }
  return [...byAddress.values()];
}

/** A message the sender wrote in these rows: a row's newest, or one in its loaded conversation. */
function messageFrom(
  rows: ReadonlyArray<ConversationSummary>,
  address: string,
): MessageSummary | null {
  for (const row of rows) {
    if (row.latest.from.address.toLowerCase() === address) return row.latest;
  }
  const listKey = appAtomRegistry.get(currentListKeyAtom);
  for (const row of rows) {
    const conversation = appAtomRegistry.get(
      conversationFamily(conversationViewKey(row.conversationId, listKey)),
    );
    if (conversation._tag !== "Success") continue;
    const found = conversation.value.messages.findLast(
      (message) => message.from.address.toLowerCase() === address,
    );
    if (found !== undefined) return found;
  }
  return null;
}

function senderName(sender: Address, message: MessageSummary | null): string {
  const fromDisplay = message?.fromDisplay;
  if (fromDisplay !== undefined && fromDisplay !== "") return fromDisplay;
  return displayName(sender);
}

async function timesEmailed(sender: Address): Promise<number> {
  const timedOut = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), HISTORY_WAIT_MILLIS),
  );
  const history = await Promise.race([loadCorrespondents([sender]), timedOut]);
  if (history === null) return 0;
  const entry = history.find(
    (candidate) => candidate.address.toLowerCase() === sender.address.toLowerCase(),
  );
  if (entry === undefined) return 0;
  return entry.identities.reduce((total, identity) => total + identity.sentCount, 0);
}

async function blockableAmong(
  rows: ReadonlyArray<ConversationSummary>,
): Promise<BlockableSender | null> {
  const senders = otherSenders(rows);
  const [only] = senders;
  if (senders.length !== 1 || only === undefined || !only.address.includes("@")) return null;
  const address = only.address.toLowerCase();
  const message = messageFrom(rows, address);
  return {
    address,
    name: senderName(only, message),
    timesEmailed: await timesEmailed(only),
    message,
  };
}

/**
 * Asks how to delete the picked conversations or the open one: delete, or delete and block the
 * sender when there is exactly one sender who is not the owner.
 */
export async function askToDelete() {
  const rows = targetRows();
  if (rows.length === 0) return;
  const scopeKey = appAtomRegistry.get(currentScopeAtom);
  const blockable = await blockableAmong(rows);
  ask({ _tag: "delete", rows, scopeKey, blockable });
}

/** Moves the conversations to Trash, as a delete always has, with Undo. */
export function deleteOnly(question: DeleteQuestion) {
  closeQuestion();
  actOnRows({ _tag: "trash" }, question.rows, { scopeKey: question.scopeKey });
}

function setBlocked(address: string, blocked: boolean) {
  return runMail(
    MailClient.MailClient.use((client) =>
      blocked
        ? client[MAIL_METHODS.blockedAdd]({ address })
        : client[MAIL_METHODS.blockedRemove]({ address }),
    ),
  );
}

/** Unblocks a sender chosen from the command palette. */
export async function unblock(sender: BlockedSender) {
  const exit = await setBlocked(sender.address, false);
  if (Exit.isFailure(exit)) {
    showToast({ title: `Couldn't unblock ${sender.address}`, tone: "error" });
    return;
  }
  appAtomRegistry.set(blockedSendersAtom, exit.value.senders);
  showToast({ title: `${sender.address} is unblocked` });
}

/**
 * Deletes the conversations, blocks their sender and settles the sender's other inbox mail, as
 * one step that Undo takes back: the mail returns and the sender is unblocked.
 */
export async function deleteAndBlock(question: DeleteQuestion) {
  const sender = question.blockable;
  if (sender === null) {
    deleteOnly(question);
    return;
  }
  closeQuestion();
  const blocked = await setBlocked(sender.address, true);
  if (Exit.isFailure(blocked)) {
    const error = failureOf(blocked);
    deleteOnly(question);
    showToast({
      title: `Couldn't block ${sender.name}`,
      description: error instanceof Error ? error.message : undefined,
      tone: "error",
    });
    return;
  }
  const trashed = question.rows.flatMap((row) =>
    row.members.map((member) => memberSummary(row, member)),
  );
  const trashedIds = new Set<string>(trashed.map((message) => message.id));
  const senderMessage = sender.message;
  const found = senderMessage === null ? [] : ((await findSenderMail(refOf(senderMessage))) ?? []);
  const others =
    senderMessage === null
      ? []
      : found.filter((ref) => !trashedIds.has(ref.id)).map((ref) => asSummary(ref, senderMessage));
  const leaving = new Set(question.rows.map((row) => row.conversationId));
  for (const conversationId of conversationsEmptiedBy(new Set(others.map((ref) => ref.id)))) {
    leaving.add(conversationId);
  }
  stepPastRows(leaving, "user", question.rows.at(-1)?.conversationId ?? null);
  const [trashBack, settleBack] = await Promise.all([
    actOnMessages({ _tag: "trash" }, trashed, { scopeKey: question.scopeKey, collectUndo: true }),
    actOnMessages({ _tag: "archive" }, others, { collectUndo: true }),
  ]);
  const movesBack = [trashBack, settleBack].filter((moveBack) => moveBack !== null);
  offerUndoAll(`Deleted. ${sender.name} is blocked`, movesBack, () => {
    void setBlocked(sender.address, false);
  });
}

/** One Undo for several moves and whatever else the step changed. */
export function offerUndoAll(
  label: string,
  movesBack: ReadonlyArray<MoveBack>,
  alsoUndo: () => void = () => undefined,
) {
  const run = () => {
    clearUndo(run);
    for (const moveBack of movesBack) queueMoveBack(moveBack);
    alsoUndo();
  };
  setUndo({ label, run });
  showToast({ title: label, action: { label: "Undo", run }, id: "undo" });
}
