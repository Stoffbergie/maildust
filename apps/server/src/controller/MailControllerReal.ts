import {
  MailboxNotFoundError,
  type Account,
  type Mailbox,
  type MailboxId,
  type MessageActionFailureReason,
  type MessageActionInput,
  type MessageActionOutcome,
  type MessageRef,
  type MessageSummary,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as MailEngine from "../engine/MailEngine.ts";
import * as MailEngineReal from "../engine/MailEngineReal.ts";
import {
  AppleScriptErrorNumbers,
  MailScripting,
  reasonForErrorNumber,
  toControllerUnavailable,
  MailScriptError,
  type ScriptMailbox,
} from "../engine/MailScripting.ts";
import * as MailScriptingLayer from "../engine/MailScriptingLayer.ts";
import { isScriptableMessageId } from "../engine/scripts/appleScriptText.ts";
import { MESSAGE_APPLIED, messageActionScript } from "../engine/scripts/messageActionScripts.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailController from "./MailController.ts";

const SCRIPT_BASE_TIMEOUT_MILLIS = 10_000;
const SCRIPT_TIMEOUT_PER_MESSAGE_MILLIS = 1_000;
const CONFIRM_TIMEOUT_MILLIS = 2_000;
const CONFIRM_POLL_INTERVAL = "25 millis";

type Action = MessageActionInput["action"];

/** A message the store found, with where its script addresses it and where it should end up. */
interface PlannedMessage {
  readonly index: number;
  readonly ref: MessageRef;
  readonly summary: MessageSummary;
  readonly source: Mailbox;
  readonly destination: Mailbox | null;
}

interface ScriptGroup {
  readonly source: Mailbox;
  readonly destination: Mailbox | null;
  readonly messages: Array<PlannedMessage>;
}

function isInMailbox(summary: MessageSummary, mailboxId: MailboxId): boolean {
  return summary.mailboxId === mailboxId || summary.labels.includes(mailboxId);
}

function isMove(action: Action): boolean {
  return action._tag === "trash" || action._tag === "archive" || action._tag === "move";
}

/**
 * The mailbox a message's script goes through. When the message is still in the mailbox the
 * client acted in, use that one: it is where the user saw it, and for Gmail, whose store keeps
 * every message in `[Gmail]/All Mail` with Inbox and the rest as labels, the label mailbox both
 * answers far faster than All Mail and decides which label a move takes away. Otherwise use the
 * mailbox the store files the message in.
 */
function sourceMailboxFor(
  ref: MessageRef,
  summary: MessageSummary,
  mailboxes: ReadonlyMap<MailboxId, Mailbox>,
): Mailbox | undefined {
  if (isInMailbox(summary, ref.mailboxId)) return mailboxes.get(ref.mailboxId);
  return mailboxes.get(summary.mailboxId);
}

function mailboxWithRole(
  mailboxes: ReadonlyMap<MailboxId, Mailbox>,
  accountId: Mailbox["accountId"],
  role: Mailbox["role"],
): Mailbox | undefined {
  for (const mailbox of mailboxes.values()) {
    if (mailbox.accountId === accountId && mailbox.role === role) return mailbox;
  }
  return undefined;
}

type Destination =
  | { readonly _tag: "none" }
  | { readonly _tag: "mailbox"; readonly mailbox: Mailbox }
  | { readonly _tag: "rejected" };

function destinationFor(
  action: Action,
  summary: MessageSummary,
  mailboxes: ReadonlyMap<MailboxId, Mailbox>,
): Destination {
  switch (action._tag) {
    case "markRead":
    case "markUnread":
    case "flag":
    case "unflag":
      return { _tag: "none" };
    case "trash":
    case "archive": {
      const role = action._tag === "trash" ? "trash" : "archive";
      const mailbox = mailboxWithRole(mailboxes, summary.accountId, role);
      if (mailbox === undefined) return { _tag: "rejected" };
      return { _tag: "mailbox", mailbox };
    }
    case "move": {
      const mailbox = mailboxes.get(action.mailboxId);
      if (mailbox === undefined || mailbox.accountId !== summary.accountId)
        return { _tag: "rejected" };
      return { _tag: "mailbox", mailbox };
    }
  }
}

function toScriptMailbox(mailbox: Mailbox, accounts: ReadonlyArray<Account>): ScriptMailbox {
  const account = accounts.find((candidate) => candidate.id === mailbox.accountId);
  return { accountId: mailbox.accountId, path: mailbox.path, isLocal: account?.kind === "local" };
}

/** Whether the store now shows what the action asked for. */
function isSettled(action: Action, planned: PlannedMessage, now: MessageSummary): boolean {
  switch (action._tag) {
    case "markRead":
      return now.isRead;
    case "markUnread":
      return !now.isRead;
    case "flag":
      return now.isFlagged;
    case "unflag":
      return !now.isFlagged;
    case "trash":
    case "archive":
    case "move": {
      if (planned.destination === null) return false;
      return isInMailbox(now, planned.destination.id) && !isInMailbox(now, planned.source.id);
    }
  }
}

function outcomeForLine(line: string | undefined): MessageActionFailureReason | "sent" {
  if (line === MESSAGE_APPLIED) return "sent";
  const errorNumber = Number(line);
  if (
    errorNumber === AppleScriptErrorNumbers.noSuchObject ||
    errorNumber === AppleScriptErrorNumbers.invalidIndex
  ) {
    return "notFound";
  }
  return "rejected";
}

/** A per-message error that means no message in the batch can succeed. */
function fatalLineError(lines: ReadonlyArray<string>): number | undefined {
  for (const line of lines) {
    const reason = reasonForErrorNumber(Number(line));
    if (reason === "automationDenied" || reason === "mailNotRunning") return Number(line);
  }
  return undefined;
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const scripting = yield* MailScripting;
  const engine = yield* MailEngine.MailEngine;

  const runGroup = Effect.fn("MailControllerReal.runGroup")(function* (
    action: Action,
    group: ScriptGroup,
    accounts: ReadonlyArray<Account>,
  ) {
    const script = messageActionScript({
      action: action._tag,
      source: toScriptMailbox(group.source, accounts),
      messageIds: group.messages.map((planned) => planned.summary.id),
      destination:
        group.destination === null || action._tag === "trash"
          ? null
          : toScriptMailbox(group.destination, accounts),
    });
    const timeoutMillis =
      SCRIPT_BASE_TIMEOUT_MILLIS + SCRIPT_TIMEOUT_PER_MESSAGE_MILLIS * group.messages.length;
    const reply = yield* scripting.run(script, { timeoutMillis });
    const lines = reply.split("\n");
    const fatal = fatalLineError(lines);
    if (fatal !== undefined) {
      return yield* new MailScriptError({
        script: script.name,
        reason: reasonForErrorNumber(fatal),
        errorNumber: fatal,
      });
    }
    return group.messages.map((planned, position) => ({
      planned,
      result: outcomeForLine(lines[position]),
    }));
  });

  const confirm = Effect.fn("MailControllerReal.confirm")(function* (
    action: Action,
    sent: ReadonlyArray<PlannedMessage>,
  ) {
    const confirmed = new Map<number, MessageActionOutcome>();
    const deadline = (yield* Clock.currentTimeMillis) + CONFIRM_TIMEOUT_MILLIS;
    let lastSeen = new Map<number, Option.Option<MessageSummary>>();
    for (;;) {
      const pending = sent.filter((planned) => !confirmed.has(planned.index));
      if (pending.length === 0) break;
      const lookups = pending.map((planned) => {
        if (planned.destination === null) return planned.ref;
        return { ...planned.ref, mailboxId: planned.destination.id };
      });
      const found = yield* store.resolveMessages(lookups);
      lastSeen = new Map(
        pending.map((planned, position) => [planned.index, found[position] ?? Option.none()]),
      );
      for (const planned of pending) {
        const now = lastSeen.get(planned.index) ?? Option.none();
        if (Option.isSome(now) && isSettled(action, planned, now.value)) {
          confirmed.set(planned.index, { _tag: "applied", ref: planned.ref, message: now.value });
        }
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) break;
      yield* Effect.sleep(CONFIRM_POLL_INTERVAL);
    }
    for (const planned of sent) {
      if (confirmed.has(planned.index)) continue;
      const now = lastSeen.get(planned.index) ?? Option.none();
      const leftSource =
        isMove(action) && (Option.isNone(now) || !isInMailbox(now.value, planned.source.id));
      if (leftSource) {
        confirmed.set(planned.index, { _tag: "applied", ref: planned.ref, message: null });
        continue;
      }
      confirmed.set(planned.index, { _tag: "failed", ref: planned.ref, reason: "timedOut" });
    }
    return confirmed;
  });

  const apply = Effect.fn("MailControllerReal.apply")(function* (input: MessageActionInput) {
    const action = input.action;
    const mailboxList = yield* store.listMailboxes;
    const mailboxes = new Map(mailboxList.map((mailbox) => [mailbox.id, mailbox]));
    if (action._tag === "move" && !mailboxes.has(action.mailboxId)) {
      return yield* new MailboxNotFoundError({ mailboxId: action.mailboxId });
    }
    const accounts = yield* store.listAccounts;
    const resolved = yield* store.resolveMessages(input.messages);

    const outcomes = new Map<number, MessageActionOutcome>();
    const groups = new Map<string, ScriptGroup>();
    input.messages.forEach((ref, index) => {
      const found = resolved[index] ?? Option.none();
      if (Option.isNone(found)) {
        outcomes.set(index, { _tag: "failed", ref, reason: "notFound" });
        return;
      }
      const summary = found.value;
      const source = sourceMailboxFor(ref, summary, mailboxes);
      const destination = destinationFor(action, summary, mailboxes);
      if (
        source === undefined ||
        destination._tag === "rejected" ||
        !isScriptableMessageId(summary.id)
      ) {
        outcomes.set(index, { _tag: "failed", ref, reason: "rejected" });
        return;
      }
      const target = destination._tag === "mailbox" ? destination.mailbox : null;
      if (target !== null && target.id === source.id) {
        outcomes.set(index, { _tag: "applied", ref, message: summary });
        return;
      }
      const groupKey = `${source.id}\u0000${target?.id ?? ""}`;
      const group = groups.get(groupKey) ?? { source, destination: target, messages: [] };
      group.messages.push({ index, ref, summary, source, destination: target });
      groups.set(groupKey, group);
    });

    if (groups.size > 0) yield* engine.ensureMailRunning;

    const sent: Array<PlannedMessage> = [];
    for (const group of groups.values()) {
      const results = yield* runGroup(action, group, accounts).pipe(
        Effect.catchTag("MailScriptError", (error) => {
          if (error.reason === "timedOut" || error.reason === "scriptFailed") {
            const reason: MessageActionFailureReason =
              error.reason === "timedOut" ? "timedOut" : "rejected";
            return Effect.succeed(group.messages.map((planned) => ({ planned, result: reason })));
          }
          return Effect.fail(toControllerUnavailable(error));
        }),
      );
      for (const { planned, result } of results) {
        if (result === "sent") {
          sent.push(planned);
          continue;
        }
        outcomes.set(planned.index, { _tag: "failed", ref: planned.ref, reason: result });
      }
    }

    const confirmed = yield* confirm(action, sent);
    for (const [index, outcome] of confirmed) outcomes.set(index, outcome);
    const ordered = input.messages.map(
      (ref, index): MessageActionOutcome =>
        outcomes.get(index) ?? { _tag: "failed", ref, reason: "rejected" },
    );
    return { outcomes: ordered };
  });

  return MailController.MailController.of({ apply });
});

/** Drives Apple Mail for message actions, then confirms each outcome against the store. */
export const layer = Layer.effect(MailController.MailController, make).pipe(
  Layer.provide(MailEngineReal.layer),
  Layer.provide(MailScriptingLayer.layer),
);
