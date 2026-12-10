import {
  LocalAccessError,
  LocalCaller,
  MAX_ACTION_MESSAGES,
  MAX_SNOOZE_KEYS,
  type AccountId,
  type LocalBlockInput,
  type LocalChange,
  type LocalFailure,
  type LocalSweepInput,
  type LocalUndoInput,
  type LocalUnsubscribeInput,
  type LocalUpdateAction,
  type LocalUpdateInput,
  type Mailbox,
  type MailboxId,
  type MessageAction,
  type MessageActionFailureReason,
  type MessageActionOutcome,
  type MessageRef,
  type MessageSummary,
  type SnoozeCommand,
  type SnoozeTarget,
  type UnsubscribeOutcome,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { isHeldBack } from "@maildust/shared/threadStatus";

import * as BlockList from "../blocking/BlockList.ts";
import { makeSettlingApply } from "../settle/settlingApply.ts";
import * as Snoozes from "../snooze/Snoozes.ts";
import * as Triage from "../snooze/Triage.ts";
import * as MailStore from "../store/MailStore.ts";
import * as SenderSweep from "../sweep/SenderSweep.ts";
import * as Unsubscriber from "../unsubscribe/Unsubscriber.ts";
import { LocalHandles } from "./LocalHandles.ts";
import {
  allFailedError,
  allowedAccounts,
  invalid,
  resolveConversation,
  resolveMailbox,
  timeInput,
} from "./localScope.ts";
import { makeLocalUndos, type UndoMessage, type UndoStep } from "./localUndos.ts";

type Resolved = Effect.Success<ReturnType<typeof resolveConversation>>;
type MarkAction = Extract<UndoStep, { readonly _tag: "mark" }>["action"];

const FAILURE_REASONS: Record<MessageActionFailureReason, string> = {
  notFound: "Apple Mail could not find its mail; it may have moved.",
  rejected: "Apple Mail refused the change.",
  timedOut: "Apple Mail did not answer in time; the change may still happen.",
  noMailbox: "Its account has no mailbox for this.",
};

const INVERSE: Record<MarkAction["_tag"], MarkAction> = {
  markRead: { _tag: "markUnread" },
  markUnread: { _tag: "markRead" },
  flag: { _tag: "unflag" },
  unflag: { _tag: "flag" },
};

function refOf(message: MessageSummary): MessageRef {
  return { id: message.id, key: message.key, mailboxId: message.mailboxId };
}

function chunks<A>(items: ReadonlyArray<A>, size: number): Array<ReadonlyArray<A>> {
  const result: Array<ReadonlyArray<A>> = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

function snoozeTarget(resolved: Resolved): SnoozeTarget {
  return {
    conversationId: resolved.conversationId,
    keys: resolved.messages
      .map((message) => message.key)
      .reverse()
      .slice(0, MAX_SNOOZE_KEYS),
  };
}

/** Organising for local connections: batches of changes, sweeps, unsubscribes, blocks and undo. */
export const makeLocalOrganise = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const handles = yield* LocalHandles;
  const settlingApply = yield* makeSettlingApply;
  const snoozes = yield* Snoozes.Snoozes;
  const sweeper = yield* SenderSweep.SenderSweep;
  const unsubscriber = yield* Unsubscriber.Unsubscriber;
  const blockList = yield* BlockList.BlockList;
  const triage = yield* Triage.Triage;
  const undos = makeLocalUndos();
  const services = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(LocalHandles, handles),
      Effect.provideService(MailStore.MailStore, store),
    );

  const mailboxFacts = Effect.gen(function* () {
    const mailboxes = yield* store.listMailboxes;
    const byId = new Map<string, Mailbox>(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
    const inInbox = (message: MessageSummary) =>
      byId.get(message.mailboxId)?.role === "inbox" ||
      message.labels.some((label) => byId.get(label)?.role === "inbox");
    const home = (message: MessageSummary): MailboxId => {
      if (byId.get(message.mailboxId)?.role === "inbox") return message.mailboxId;
      const inboxLabel = message.labels.find((label) => byId.get(label)?.role === "inbox");
      return inboxLabel ?? message.mailboxId;
    };
    const accountOf = (mailboxId: MailboxId): AccountId | undefined =>
      byId.get(mailboxId)?.accountId;
    return { byId, inInbox, home, accountOf };
  });

  const resolveAll = Effect.fn("LocalAccess.resolveAll")(function* (
    conversationHandles: ReadonlyArray<string>,
  ) {
    const resolved: Array<Resolved> = [];
    const failed: Array<LocalFailure> = [];
    const failedErrors: Array<{ readonly handle: string; readonly error: LocalAccessError }> = [];
    for (const handle of new Set(conversationHandles)) {
      const result = yield* Effect.result(services(resolveConversation(handle)));
      if (Result.isSuccess(result)) resolved.push(result.success);
      else if (result.failure._tag === "LocalAccessError") {
        failedErrors.push({ handle, error: result.failure });
        failed.push({ handle, reason: result.failure.detail });
      } else return yield* result.failure;
    }
    return { resolved, failed, failedErrors };
  });

  /** The newest message in a conversation from someone other than the owner. */
  const newestFromOthers = Effect.fn("LocalAccess.newestFromOthers")(function* (handle: string) {
    const { messages } = yield* services(resolveConversation(handle));
    const accounts = yield* store.listAccounts;
    const own = new Set(
      accounts.flatMap((account) =>
        account.identities.map((identity) => identity.address.toLowerCase()),
      ),
    );
    const message = messages.findLast(
      (candidate) => !own.has(candidate.from.address.toLowerCase()),
    );
    if (message === undefined) {
      return yield* invalid(
        "Every message in that conversation is from the owner.",
        "Pick a conversation with a message from the sender.",
      );
    }
    return message;
  });

  /**
   * Runs one message action in batches Mail accepts. Returns, for each message asked about, its
   * outcome, in the order asked.
   */
  const applyAction = Effect.fn("LocalAccess.applyAction")(function* (
    action: MessageAction,
    messages: ReadonlyArray<MessageSummary>,
    onlyFromInbox: boolean,
  ) {
    const outcomes: Array<MessageActionOutcome> = [];
    for (const batch of chunks(messages, MAX_ACTION_MESSAGES)) {
      const result = yield* settlingApply({
        action,
        messages: batch.map(refOf),
        ...(onlyFromInbox ? { onlyFromInbox } : {}),
      });
      outcomes.push(...result.outcomes);
    }
    return outcomes;
  });

  /** The messages of a conversation an action changes, the way the app picks them. */
  function chosenMessages(
    action: Exclude<LocalUpdateAction, "snooze" | "unsnooze">,
    messages: ReadonlyArray<MessageSummary>,
    facts: Effect.Success<typeof mailboxFacts>,
    target: Mailbox | undefined,
  ): ReadonlyArray<MessageSummary> {
    const newest = messages.slice(-1);
    switch (action) {
      case "read":
        return messages.filter((message) => !message.isRead);
      case "unread":
        return newest.filter((message) => message.isRead);
      case "flag":
        return newest.filter((message) => !message.isFlagged);
      case "unflag":
        return messages.filter((message) => message.isFlagged);
      case "settle":
        return messages.filter(facts.inInbox);
      case "trash":
        return messages.filter((message) => facts.byId.get(message.mailboxId)?.role !== "trash");
      case "move":
        return messages.filter(
          (message) =>
            message.accountId === target?.accountId &&
            message.mailboxId !== target.id &&
            !message.labels.includes(target.id),
        );
    }
  }

  function messageAction(
    action: Exclude<LocalUpdateAction, "snooze" | "unsnooze">,
    target: Mailbox | undefined,
  ): MessageAction {
    switch (action) {
      case "read":
        return { _tag: "markRead" };
      case "unread":
        return { _tag: "markUnread" };
      case "flag":
        return { _tag: "flag" };
      case "unflag":
        return { _tag: "unflag" };
      case "settle":
        return { _tag: "archive" };
      case "trash":
        return { _tag: "trash" };
      case "move":
        return { _tag: "move", mailboxId: target?.id ?? ("" as MailboxId) };
    }
  }

  /**
   * The steps that take back what an action did: marks flip back, and mail that left its home
   * mailbox goes back, including mail a failed move left somewhere else. Mail still at home after
   * a move, such as a Gmail message that only gained a label, has nothing to undo, as in the app.
   */
  function undoSteps(
    action: MessageAction,
    results: ReadonlyArray<{
      readonly original: MessageSummary;
      readonly outcome: MessageActionOutcome;
    }>,
    facts: Effect.Success<typeof mailboxFacts>,
  ): Array<UndoStep> {
    const undoMessage = (message: MessageSummary): UndoMessage => ({
      accountId: message.accountId,
      key: message.key,
      conversationId: message.conversationId,
    });
    if (action._tag === "archive" || action._tag === "trash" || action._tag === "move") {
      const byHome = new Map<MailboxId, Array<UndoMessage>>();
      for (const { original, outcome } of results) {
        const now = outcome.message ?? null;
        const left = outcome._tag === "applied" || now !== null;
        if (!left) continue;
        const home = facts.home(original);
        const stillHome = now !== null && (now.mailboxId === home || now.labels.includes(home));
        if (stillHome) continue;
        byHome.set(home, [...(byHome.get(home) ?? []), undoMessage(original)]);
      }
      return [...byHome].map(([home, messages]) => ({ _tag: "moveBack", home, messages }));
    }
    const applied = results.filter(({ outcome }) => outcome._tag === "applied");
    if (applied.length === 0) return [];
    return [
      {
        _tag: "mark",
        action: INVERSE[action._tag],
        messages: applied.map(({ original }) => undoMessage(original)),
      },
    ];
  }

  /** Carries out a message action on conversations and reports it as a change with its undo. */
  const changeMessages = Effect.fn("LocalAccess.changeMessages")(function* (options: {
    readonly action: MessageAction;
    readonly picked: ReadonlyArray<{
      readonly handle: string;
      readonly messages: ReadonlyArray<MessageSummary>;
    }>;
    readonly failed: ReadonlyArray<LocalFailure>;
    readonly onlyFromInbox: boolean;
    readonly dryRun: boolean;
  }) {
    const facts = yield* mailboxFacts;
    const caller = yield* LocalCaller;
    const flat = options.picked.flatMap((entry) =>
      entry.messages.map((message) => ({ handle: entry.handle, message })),
    );
    const failed = [...options.failed];
    if (options.dryRun || flat.length === 0) {
      const change: LocalChange = {
        dryRun: options.dryRun,
        changed: options.picked.filter((entry) => entry.messages.length > 0).length,
        messages: flat.length,
        failed,
        undo: null,
      };
      return change;
    }
    const outcomes = yield* applyAction(
      options.action,
      flat.map((entry) => entry.message),
      options.onlyFromInbox,
    );
    const applied: Array<MessageSummary> = [];
    const changedHandles = new Set<string>();
    const failedHandles = new Set<string>();
    outcomes.forEach((outcome, index) => {
      const entry = flat[index];
      if (entry === undefined) return;
      if (outcome._tag === "applied") {
        applied.push(entry.message);
        changedHandles.add(entry.handle);
        return;
      }
      if (failedHandles.has(entry.handle)) return;
      failedHandles.add(entry.handle);
      failed.push({ handle: entry.handle, reason: FAILURE_REASONS[outcome.reason] });
    });
    const results = flat.flatMap((entry, index) => {
      const outcome = outcomes[index];
      return outcome === undefined ? [] : [{ original: entry.message, outcome }];
    });
    const undo = yield* undos.save({
      connectionId: caller.id,
      steps: undoSteps(options.action, results, facts),
    });
    const change: LocalChange = {
      dryRun: false,
      changed: changedHandles.size,
      messages: applied.length,
      failed,
      undo,
    };
    return change;
  });

  const snoozeUpdate = Effect.fn("LocalAccess.snoozeUpdate")(function* (
    input: LocalUpdateInput,
    resolved: ReadonlyArray<Resolved>,
    failedBefore: ReadonlyArray<LocalFailure>,
  ) {
    const caller = yield* LocalCaller;
    const failed = [...failedBefore];
    const facts = yield* mailboxFacts;
    const snoozedRows = yield* triage.listConversations({ scope: { _tag: "snoozed" } });
    let command: SnoozeCommand;
    if (input.action === "snooze") {
      const until = yield* timeInput("until", input.until, { requireOffset: true });
      const now = yield* Clock.currentTimeMillis;
      if (until === undefined || until <= now) {
        return yield* invalid(
          "Snooze needs an until time in the future.",
          "Give until as an ISO 8601 time after now.",
        );
      }
      command = {
        _tag: "snooze",
        wakeAt: DateTime.formatIso(DateTime.makeUnsafe(until)),
        reason: { _tag: "time" },
      };
    } else {
      command = { _tag: "wake" };
    }
    const snoozedNow = (target: Resolved) => {
      const row = snoozedRows.conversations.find(
        (candidate) => candidate.conversationId === target.conversationId,
      );
      if (row?.snooze === undefined || !isHeldBack(row.snooze._tag)) return undefined;
      return row.snooze;
    };
    const eligible = resolved.filter((target) => {
      if (target.elsewhere > 0) {
        failed.push({
          handle: target.handle,
          reason: "It also holds mail in an account this connection may not use.",
        });
        return false;
      }
      if (input.action === "unsnooze") return snoozedNow(target) !== undefined;
      if (target.messages.some(facts.inInbox)) return true;
      const archivedFlagged = target.messages.some(
        (message) => message.isFlagged && facts.byId.get(message.mailboxId)?.role === "archive",
      );
      const reason = archivedFlagged
        ? "It is archived (shown in inbox only because it is flagged) and cannot be snoozed."
        : "It is not in the inbox.";
      failed.push({ handle: target.handle, reason });
      return false;
    });
    if (input.dryRun === true || eligible.length === 0) {
      const change: LocalChange = {
        dryRun: input.dryRun === true,
        changed: eligible.length,
        failed,
        undo: null,
      };
      return change;
    }
    const done: Array<Resolved> = [];
    const steps: Array<UndoStep> = [];
    for (const target of eligible) {
      const asTarget = snoozeTarget(target);
      const result = yield* Effect.result(snoozes.apply({ command, targets: [asTarget] }));
      if (Result.isFailure(result)) {
        if (result.failure._tag === "MailStoreUnavailableError") return yield* result.failure;
        failed.push({ handle: target.handle, reason: result.failure.message });
        continue;
      }
      const change = result.success[0];
      if (change === undefined) continue;
      done.push(target);
      steps.push({
        _tag: "snooze",
        target: asTarget,
        ...change,
        accountIds: [...new Set(target.messages.map((message) => message.accountId))],
      });
    }
    const undo = yield* undos.save({ connectionId: caller.id, steps });
    const change: LocalChange = {
      dryRun: false,
      changed: done.length,
      failed,
      undo,
    };
    return change;
  });

  const update = Effect.fn("LocalAccess.update")(function* (input: LocalUpdateInput) {
    if (input.until !== undefined && input.action !== "snooze") {
      return yield* invalid("until only applies to snooze.", "Omit until, or pass action snooze.");
    }
    if (input.mailbox !== undefined && input.action !== "move") {
      return yield* invalid("mailbox only applies to move.", "Omit mailbox, or pass action move.");
    }
    const { resolved, failed, failedErrors } = yield* resolveAll(input.conversations);
    const [firstFailure, ...restFailures] = failedErrors;
    if (resolved.length === 0 && firstFailure !== undefined) {
      return yield* allFailedError("updated", [firstFailure, ...restFailures]);
    }
    if (input.action === "snooze" || input.action === "unsnooze") {
      return yield* snoozeUpdate(input, resolved, failed);
    }
    const action = input.action;
    let target: Mailbox | undefined;
    if (action === "move") {
      if (input.mailbox === undefined) {
        return yield* invalid("Move needs a mailbox.", "Pass a mailbox handle from overview.");
      }
      target = yield* services(resolveMailbox(input.mailbox));
    }
    if (
      target !== undefined &&
      resolved.length > 0 &&
      failed.length === 0 &&
      resolved.every(
        (conversation) =>
          !conversation.messages.some((message) => message.accountId === target.accountId),
      )
    ) {
      const detail =
        resolved.length === 1
          ? "That mailbox is in another account."
          : `None of the ${resolved.length} conversations are in that mailbox's account.`;
      const next =
        resolved.length === 1
          ? "Pick a mailbox from overview in the same account as the conversation."
          : "Pick a mailbox from overview in the same account as the conversations.";
      return yield* invalid(detail, next);
    }
    const facts = yield* mailboxFacts;
    const picked = resolved.flatMap((conversation) => {
      const messages = chosenMessages(action, conversation.messages, facts, target);
      const inOtherAccount =
        target !== undefined &&
        !conversation.messages.some((message) => message.accountId === target.accountId);
      if (inOtherAccount) {
        failed.push({
          handle: conversation.handle,
          reason: "That mailbox is in another account.",
        });
        return [];
      }
      return [{ handle: conversation.handle, messages }];
    });
    return yield* changeMessages({
      action: messageAction(action, target),
      picked,
      failed,
      onlyFromInbox: action === "settle",
      dryRun: input.dryRun === true,
    });
  });

  const sweep = Effect.fn("LocalAccess.sweep")(function* (input: LocalSweepInput) {
    const allowed = yield* allowedAccounts;
    const message = yield* newestFromOthers(input.conversation);
    const facts = yield* mailboxFacts;
    const found = yield* sweeper.find({ message: refOf(message) });
    const refs = found.messages.filter((ref) => allowed.has(facts.accountOf(ref.mailboxId) ?? ""));
    const summaries = (yield* store.resolveMessages(refs)).flatMap((summary) =>
      Option.toArray(summary),
    );
    const byConversation = new Map<string, Array<MessageSummary>>();
    for (const summary of summaries) {
      const group = byConversation.get(summary.conversationId) ?? [];
      group.push(summary);
      byConversation.set(summary.conversationId, group);
    }
    const change = yield* changeMessages({
      action: { _tag: "archive" },
      picked: [...byConversation].map(([conversationId, messages]) => ({
        handle: conversationId,
        messages,
      })),
      failed: [],
      onlyFromInbox: true,
      dryRun: input.dryRun === true,
    });
    return {
      ...change,
      failed: change.failed.map((failure) => ({ handle: "", reason: failure.reason })),
      sender: found.address,
    };
  });

  const unsubscribe = Effect.fn("LocalAccess.unsubscribe")(function* (
    input: LocalUnsubscribeInput,
  ) {
    const caller = yield* LocalCaller;
    const message = yield* newestFromOthers(input.conversation);
    const detail = yield* store
      .getMessageDetail(refOf(message))
      .pipe(Effect.flatMap(unsubscriber.annotate));
    const dryRun = input.dryRun === true;
    const offer = detail.unsubscribe;
    if (offer === undefined) {
      return {
        dryRun,
        outcome: "failed" as const,
        detail: "This message offers no way to unsubscribe.",
      };
    }
    if (offer.unsubscribedAt !== null) {
      return {
        dryRun,
        outcome: "alreadyDone" as const,
        detail: "Maildust already unsubscribed from this list.",
      };
    }
    const mayEmail = caller.groups.includes("send") && caller.sendTo === "anyone";
    const usable = mayEmail
      ? offer.methods
      : offer.methods.filter((method) => method._tag !== "email");
    const first = usable[0];
    if (first === undefined) {
      return yield* new LocalAccessError({
        code: "notPermitted",
        detail:
          "This list only takes an email to unsubscribe, and this connection may not email it.",
        next: "Ask the owner to unsubscribe in Maildust, or to let this connection send to anyone.",
      });
    }
    if (dryRun) {
      if (first._tag === "page") {
        return {
          dryRun,
          outcome: "needsOwner" as const,
          method: "page" as const,
          url: first.url,
          detail: "The list wants its page finished by a person; open url for the owner.",
        };
      }
      return {
        dryRun,
        outcome: "wouldTry" as const,
        method: first._tag,
        detail: `Would unsubscribe by ${first._tag}.`,
      };
    }
    const outcome: UnsubscribeOutcome = yield* unsubscriber.run(
      { message: refOf(message), canRunPage: false },
      { canSend: mayEmail },
    );
    switch (outcome._tag) {
      case "done":
        return {
          dryRun,
          outcome: outcome.alreadyDone ? ("alreadyDone" as const) : ("done" as const),
          method: outcome.method,
          detail: "Unsubscribed.",
        };
      case "runPage":
        return {
          dryRun,
          outcome: "needsOwner" as const,
          method: "page" as const,
          url: outcome.url,
          detail: "The list wants its page finished by a person.",
        };
      case "needsYou":
        return {
          dryRun,
          outcome: "needsOwner" as const,
          method: "page" as const,
          ...(outcome.url === null ? {} : { url: outcome.url }),
          detail: "The list wants its page finished by a person.",
        };
      case "failed":
        return {
          dryRun,
          outcome: "failed" as const,
          detail: `Unsubscribing failed: ${outcome.reason}.`,
        };
    }
  });

  const block = Effect.fn("LocalAccess.block")(function* (input: LocalBlockInput) {
    const caller = yield* LocalCaller;
    const accounts = yield* store.listAccounts;
    const everyAccount = accounts.every((account) => caller.accountIds.includes(account.id));
    if (!everyAccount) {
      return yield* new LocalAccessError({
        code: "notPermitted",
        detail: "Blocking applies to every account, and this connection may not use them all.",
        next: "Ask the owner to block the sender in Maildust.",
      });
    }
    const message = yield* newestFromOthers(input.conversation);
    const sender = message.from.address.toLowerCase();
    const blocked = yield* blockList.list;
    const already = blocked.senders.some((entry) => entry.address === sender);
    if (input.dryRun === true || already) {
      return { dryRun: input.dryRun === true, sender, added: !already, undo: null };
    }
    const result = yield* blockList
      .add(sender)
      .pipe(
        Effect.catchTag("BlockRefusedError", (error) =>
          invalid(error.message, "Pick a conversation from someone else."),
        ),
      );
    const undo = result.added
      ? yield* undos.save({
          connectionId: caller.id,
          steps: [{ _tag: "unblock", address: sender }],
        })
      : null;
    return { dryRun: false, sender, added: result.added, undo };
  });

  /** The copies of these messages Mail has now, in allowed accounts, skipping those at `home`. */
  const currentCopies = Effect.fn("LocalAccess.currentCopies")(function* (
    messages: ReadonlyArray<UndoMessage>,
    home: MailboxId | null,
  ) {
    const allowed = yield* allowedAccounts;
    const copies: Array<{ readonly copy: MessageSummary; readonly conversationId: string }> = [];
    for (const message of messages) {
      if (!allowed.has(message.accountId)) continue;
      const found = yield* store.findMessagesByKey(message.key);
      const inAccount = found.filter((copy) => copy.accountId === message.accountId);
      const atHome =
        home !== null &&
        inAccount.some((copy) => copy.mailboxId === home || copy.labels.includes(home));
      const copy = inAccount[0];
      if (atHome || copy === undefined) continue;
      copies.push({ copy, conversationId: message.conversationId });
    }
    return copies;
  });

  const undo = Effect.fn("LocalAccess.undo")(function* (input: LocalUndoInput) {
    const caller = yield* LocalCaller;
    const dryRun = input.dryRun === true;
    const accounts = yield* store.listAccounts;
    const everyAccount = accounts.every((account) => caller.accountIds.includes(account.id));
    const allowed = yield* allowedAccounts;
    const record = dryRun
      ? yield* undos.find(input.undo, caller.id)
      : yield* undos.take(input.undo, caller.id);
    const failed: Array<LocalFailure> = [];
    const conversations = new Set<string>();
    let messages = 0;
    let unblocked = 0;
    let hasMessageSteps = false;
    for (const step of record.steps) {
      switch (step._tag) {
        case "moveBack":
        case "mark": {
          hasMessageSteps = true;
          const home = step._tag === "moveBack" ? step.home : null;
          const copies = yield* currentCopies(step.messages, home);
          if (dryRun) {
            messages += copies.length;
            for (const { conversationId } of copies) conversations.add(conversationId);
            break;
          }
          if (copies.length === 0) break;
          const action: MessageAction =
            step._tag === "moveBack" ? { _tag: "move", mailboxId: step.home } : step.action;
          const outcomes = yield* applyAction(
            action,
            copies.map(({ copy }) => copy),
            false,
          );
          outcomes.forEach((outcome, index) => {
            const conversationId = copies[index]?.conversationId;
            if (outcome._tag === "applied") {
              messages += 1;
              if (conversationId !== undefined) conversations.add(conversationId);
              return;
            }
            failed.push({ handle: "", reason: FAILURE_REASONS[outcome.reason] });
          });
          break;
        }
        case "snooze": {
          if (!step.accountIds.every((accountId) => allowed.has(accountId))) {
            failed.push({ handle: "", reason: "It is in an account this connection may not use." });
            break;
          }
          const current = Snoozes.entryFor(yield* snoozes.entries, step.target);
          if (!Snoozes.isSameEntry(current, step.left)) break;
          if (dryRun) {
            conversations.add(step.target.conversationId);
            break;
          }
          const result = yield* Effect.result(snoozes.restore(step));
          if (Result.isFailure(result)) {
            failed.push({ handle: "", reason: result.failure.message });
            break;
          }
          if (result.success) conversations.add(step.target.conversationId);
          break;
        }
        case "unblock": {
          if (!everyAccount) {
            failed.push({
              handle: "",
              reason:
                "Lifting a block applies to every account, and this connection may not use them all.",
            });
            break;
          }
          const blocked = yield* blockList.list;
          if (!blocked.senders.some((entry) => entry.address === step.address)) break;
          if (!dryRun) yield* blockList.remove(step.address);
          unblocked += 1;
          break;
        }
      }
    }
    const change: LocalChange = {
      dryRun,
      changed: conversations.size + unblocked,
      ...(hasMessageSteps ? { messages } : {}),
      failed,
      undo: null,
    };
    return change;
  });

  return { update, sweep, unsubscribe, block, undo };
});
