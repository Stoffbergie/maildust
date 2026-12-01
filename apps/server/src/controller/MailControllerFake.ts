import {
  MailboxNotFoundError,
  MailControllerUnavailableError,
  type MailboxId,
  type MailboxRole,
  type MessageAction,
  type MessageActionOutcome,
  type MessageId,
  type MessageKey,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as FakeMailData from "../fake/FakeMailData.ts";
import {
  type FakeMailState,
  type FakeMessage,
  findMessage,
  mailboxIdFor,
  makeRowId,
} from "../fake/fakeSeed.ts";
import { ARCHIVE_NAMES } from "../store/mailboxCatalog.ts";
import * as MailController from "./MailController.ts";

const SCRIPTING_LATENCY = "120 millis";

interface Touched {
  readonly mailboxIds: Array<MailboxId>;
  readonly messageIds: Array<MessageId>;
  readonly removedMessageIds: Array<MessageId>;
  readonly messageKeys: Array<MessageKey>;
}

function targetMailboxId(
  state: FakeMailState,
  message: FakeMessage,
  action: MessageAction,
): MailboxId | "none" | "missing" | "otherAccount" {
  const byRole = (role: MailboxRole) =>
    state.mailboxes.find(
      (mailbox) => mailbox.accountId === message.summary.accountId && mailbox.role === role,
    )?.id ?? "none";
  switch (action._tag) {
    case "archive":
    case "trash": {
      const found = byRole(action._tag);
      if (found !== "none") return found;
      if (action._tag === "archive") {
        const named = archiveByName(state, message.summary.accountId);
        if (named !== undefined) return named.id;
      }
      return "missing";
    }
    case "move": {
      const target = state.mailboxes.find((mailbox) => mailbox.id === action.mailboxId);
      if (target === undefined) return "none";
      return target.accountId === message.summary.accountId ? target.id : "otherAccount";
    }
    default:
      return "none";
  }
}

function updateState(message: FakeMessage, action: MessageAction): FakeMessage {
  switch (action._tag) {
    case "markRead":
      return { ...message, summary: { ...message.summary, isRead: true } };
    case "markUnread":
      return { ...message, summary: { ...message.summary, isRead: false } };
    case "flag":
      return { ...message, summary: { ...message.summary, isFlagged: true } };
    case "unflag":
      return { ...message, summary: { ...message.summary, isFlagged: false } };
    default:
      return message;
  }
}

function isInInbox(state: FakeMailState, message: FakeMessage): boolean {
  const inboxIds = new Set(
    state.mailboxes.filter((mailbox) => mailbox.role === "inbox").map((mailbox) => mailbox.id),
  );
  const { mailboxId, labels } = message.summary;
  return inboxIds.has(mailboxId) || labels.some((label) => inboxIds.has(label));
}

/** A mailbox whose name the catalogue knows for an archive, though the store lists none as one. */
function archiveByName(state: FakeMailState, accountId: FakeMessage["summary"]["accountId"]) {
  const names = new Set(ARCHIVE_NAMES.map((name) => name.toLowerCase()));
  return state.mailboxes.find(
    (mailbox) =>
      mailbox.accountId === accountId &&
      mailbox.path.length === 1 &&
      names.has((mailbox.path[0] ?? "").toLowerCase()),
  );
}

/** Accounts that Mail gives an Archive the first time something is archived there. */
const MAKES_ARCHIVE = new Set(["icloud", "imap"]);

/** The state with an Archive made for each iCloud or IMAP account being archived from that has none. */
function withArchivesMade(
  state: FakeMailState,
  input: Parameters<MailController.MailController["Service"]["apply"]>[0],
): FakeMailState {
  if (input.action._tag !== "archive") return state;
  const mailboxes = [...state.mailboxes];
  for (const ref of input.messages) {
    const accountId = findMessage(state, ref)?.summary.accountId;
    const kind = state.accounts.find((account) => account.id === accountId)?.kind;
    if (accountId === undefined || kind === undefined || !MAKES_ARCHIVE.has(kind)) continue;
    const hasArchive = mailboxes.some(
      (mailbox) => mailbox.accountId === accountId && mailbox.role === "archive",
    );
    if (hasArchive || archiveByName({ ...state, mailboxes }, accountId) !== undefined) continue;
    mailboxes.push({
      id: mailboxIdFor(accountId, ["Archive"]),
      accountId,
      path: ["Archive"],
      displayName: "Archive",
      role: "archive",
    });
  }
  if (mailboxes.length === state.mailboxes.length) return state;
  return { ...state, mailboxes };
}

function isMove(action: MessageAction): boolean {
  return action._tag === "archive" || action._tag === "trash" || action._tag === "move";
}

function applyAction(
  state: FakeMailState,
  input: Parameters<MailController.MailController["Service"]["apply"]>[0],
): readonly [ReadonlyArray<MessageActionOutcome>, FakeMailState, Touched] {
  const messages = new Map(state.messages);
  let nextRowId = state.nextRowId;
  const touched: Touched = {
    mailboxIds: [],
    messageIds: [],
    removedMessageIds: [],
    messageKeys: [],
  };
  const outcomes = input.messages.map((ref): MessageActionOutcome => {
    const current = findMessage({ ...state, messages }, ref);
    if (current === undefined) return { _tag: "failed", ref, reason: "notFound" };
    if (input.onlyFromInbox === true && !isInInbox(state, current)) {
      return { _tag: "failed", ref, reason: "notFound" };
    }
    touched.messageKeys.push(current.summary.key);
    touched.mailboxIds.push(current.summary.mailboxId, ...current.summary.labels);
    if (!isMove(input.action)) {
      const updated = updateState(current, input.action);
      messages.set(updated.summary.id, updated);
      touched.messageIds.push(updated.summary.id);
      return { _tag: "applied", ref, message: updated.summary };
    }
    const target = targetMailboxId(state, current, input.action);
    if (target === "missing") return { _tag: "failed", ref, reason: "noMailbox" };
    if (target === "otherAccount" || target === "none") {
      return { _tag: "failed", ref, reason: "rejected" };
    }
    if (target === current.summary.mailboxId && current.summary.labels.length === 0) {
      return { _tag: "applied", ref, message: current.summary };
    }
    const moved: FakeMessage = {
      ...current,
      summary: { ...current.summary, id: makeRowId(nextRowId), mailboxId: target, labels: [] },
    };
    nextRowId += 1;
    messages.delete(current.summary.id);
    messages.set(moved.summary.id, moved);
    touched.removedMessageIds.push(current.summary.id);
    touched.messageIds.push(moved.summary.id);
    touched.mailboxIds.push(target);
    return { _tag: "applied", ref, message: moved.summary };
  });
  return [outcomes, { ...state, messages, nextRowId }, touched];
}

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;
  const config = yield* ServerConfig.ServerConfig;

  const apply = Effect.fn("MailControllerFake.apply")(function* (
    input: Parameters<MailController.MailController["Service"]["apply"]>[0],
    options?: { readonly stillWanted?: Effect.Effect<boolean> },
  ) {
    const action = input.action;
    if (config.scripting === "readonly") {
      return yield* new MailControllerUnavailableError({ reason: "readOnly" });
    }
    if (action._tag === "move") {
      const state = yield* data.read;
      if (!state.mailboxes.some((mailbox) => mailbox.id === action.mailboxId)) {
        return yield* new MailboxNotFoundError({ mailboxId: action.mailboxId });
      }
    }
    yield* Effect.sleep(SCRIPTING_LATENCY);
    if (options?.stillWanted !== undefined && !(yield* options.stillWanted)) {
      const skipped = input.messages.map((ref): MessageActionOutcome => ({
        _tag: "failed",
        ref,
        reason: "notFound",
      }));
      return { outcomes: skipped };
    }
    const outcomes = yield* data.modify((state) => {
      const [result, next, touched] = applyAction(withArchivesMade(state, input), input);
      const changed = touched.messageKeys.length > 0;
      return [result, next, changed ? touched : undefined] as const;
    });
    return { outcomes };
  });

  return MailController.MailController.of({ apply });
});

export const layer = Layer.effect(MailController.MailController, make).pipe(
  Layer.provide(FakeMailData.layer),
);
