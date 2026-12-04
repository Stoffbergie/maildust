import {
  MAIL_METHODS,
  type Address,
  type BlockedSender,
  type ConversationSummary,
  type MessageSummary,
} from "@maildust/contracts";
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
import {
  type BlockableSender,
  type DeleteQuestion,
  ask,
  closeQuestion,
  questionTarget,
} from "./questions";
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
 * Asks how to delete the picked conversations or the open one, or the conversations given:
 * delete, or delete and block the sender when there is exactly one sender who is not the owner.
 */
export async function askToDelete(explicitRows?: ReadonlyArray<ConversationSummary>) {
  const rows = explicitRows ?? targetRows();
  if (rows.length === 0) return;
  const target = questionTarget();
  const scopeKey = appAtomRegistry.get(currentScopeAtom);
  const blockable = await blockableAmong(rows);
  ask({ _tag: "delete", rows, scopeKey, blockable }, target);
}

/** Moves the conversations to Trash, as a delete always has, with Undo. */
export function deleteOnly(question: DeleteQuestion) {
  closeQuestion();
  actOnRows({ _tag: "trash" }, question.rows, { scopeKey: question.scopeKey });
}

function block(address: string) {
  return runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.blockedAdd]({ address })),
  );
}

function removeBlock(address: string) {
  return runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.blockedRemove]({ address })),
  );
}

function errorWords(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

/** Unblocks a sender chosen from the command palette. */
export async function unblock(sender: BlockedSender) {
  const exit = await removeBlock(sender.address);
  if (Exit.isFailure(exit)) {
    showToast({
      title: `Couldn't unblock ${sender.address}`,
      description: errorWords(failureOf(exit)),
      tone: "error",
    });
    return;
  }
  appAtomRegistry.set(blockedSendersAtom, exit.value.senders);
  showToast({ title: `${sender.address} is unblocked` });
}

/**
 * Deletes the conversations, then blocks their sender and settles the sender's other inbox mail,
 * as one step that Undo takes back: the mail returns, and the sender is unblocked when this step
 * blocked them. Nothing is blocked when the delete did not happen, and the toast says only what
 * Mail confirmed.
 */
export async function deleteAndBlock(question: DeleteQuestion) {
  const sender = question.blockable;
  if (sender === null) {
    deleteOnly(question);
    return;
  }
  closeQuestion();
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
  stepPastRows(
    new Set(question.rows.map((row) => row.conversationId)),
    "user",
    question.rows.at(-1)?.conversationId ?? null,
  );
  const deleted = await actOnMessages({ _tag: "trash" }, trashed, {
    scopeKey: question.scopeKey,
    collectUndo: true,
  });
  if (deleted.applied === 0) return;
  const movesBack: Array<MoveBack> = [];
  if (deleted.moveBack !== null) movesBack.push(deleted.moveBack);
  const blocked = await block(sender.address);
  if (Exit.isFailure(blocked)) {
    offerUndoAll(`Deleted. Couldn't block ${sender.name}`, movesBack);
    showToast({
      title: `Couldn't block ${sender.name}`,
      description: errorWords(failureOf(blocked)),
      tone: "error",
    });
    return;
  }
  const madeTheBlock = blocked.value.added;
  stepPastRows(conversationsEmptiedBy(new Set(others.map((ref) => ref.id))), "app");
  const settled = await actOnMessages({ _tag: "archive" }, others, { collectUndo: true });
  if (settled.moveBack !== null) movesBack.push(settled.moveBack);
  offerUndoAll(`Deleted. ${sender.name} is blocked`, movesBack, () => {
    if (madeTheBlock) void unblockAfterUndo(sender);
  });
}

/** Takes back a block on Undo, and says so when it could not, since the mail is back anyway. */
async function unblockAfterUndo(sender: BlockableSender) {
  const exit = await removeBlock(sender.address);
  if (Exit.isSuccess(exit)) return;
  showToast({
    title: `The mail is back, but ${sender.name} is still blocked`,
    description: errorWords(failureOf(exit)),
    tone: "error",
    timeout: 0,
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
