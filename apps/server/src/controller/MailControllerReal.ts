import {
  MailboxNotFoundError,
  MailControllerUnavailableError,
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
import {
  ARCHIVE_USED,
  type ArchiveLookup,
  MAILBOX_NOT_MADE,
  MESSAGE_APPLIED,
  messageActionScript,
} from "../engine/scripts/messageActionScripts.ts";
import { ARCHIVE_NAMES } from "../store/mailboxCatalog.ts";
import * as MailStore from "../store/MailStore.ts";
import * as MailController from "./MailController.ts";

const SCRIPT_BASE_TIMEOUT_MILLIS = 10_000;
const SCRIPT_TIMEOUT_PER_MESSAGE_MILLIS = 1_000;
const CONFIRM_TIMEOUT_MILLIS = 2_000;
/** How long a settle waits for the store to list an archive the script found or made. */
const ARCHIVE_LISTED_TIMEOUT_MILLIS = 6_000;
const CONFIRM_POLL_INTERVAL = "25 millis";
/** How long the first leg of a Gmail archive may take to show the message in Trash. */
const GMAIL_TRASH_TIMEOUT_MILLIS = 5_000;

type Action = MessageActionInput["action"];

/** A message the store found, with where its script addresses it and where it should end up. */
interface PlannedMessage {
  readonly index: number;
  readonly ref: MessageRef;
  readonly summary: MessageSummary;
  readonly source: Mailbox;
  readonly destination: Mailbox | null;
  /** Where the script looks for the account's archive, or makes one, when the store lists none. */
  readonly lookup: ArchiveLookup | null;
  /** The archive the script used, once it has run. */
  readonly archivePath: ReadonlyArray<string> | null;
  /** True for a Gmail archive, which passes through Trash. */
  readonly twoMoves: boolean;
}

interface ScriptGroup {
  readonly source: Mailbox;
  readonly destination: Mailbox | null;
  readonly lookup: ArchiveLookup | null;
  readonly messages: Array<PlannedMessage>;
  /** Set for a Gmail archive: the account's Trash, which the message passes through. */
  readonly via: Mailbox | null;
}

type GroupResult = ReadonlyArray<{
  readonly planned: PlannedMessage;
  readonly result: MessageActionFailureReason | "sent";
  /** Where a failure left the message, when that is not where it was. */
  readonly leftIn?: MessageSummary;
  /** The archive a looked-up archive script moved it to. */
  readonly archivePath?: ReadonlyArray<string>;
}>;

function isInMailbox(summary: MessageSummary, mailboxId: MailboxId): boolean {
  return summary.mailboxId === mailboxId || summary.labels.includes(mailboxId);
}

function isMove(action: Action): boolean {
  return action._tag === "trash" || action._tag === "archive" || action._tag === "move";
}

/**
 * The mailbox a message's script goes through. Gmail's store keeps every message in
 * `[Gmail]/All Mail` with Inbox and the rest as labels, and a label mailbox both answers far faster
 * than All Mail and decides which label a move takes away. So: the label the client acted in when
 * the message carries it, else the message's Inbox label when it has one, else the mailbox the
 * store files it in.
 */
function sourceMailboxFor(
  ref: MessageRef,
  summary: MessageSummary,
  mailboxes: ReadonlyMap<MailboxId, Mailbox>,
): Mailbox | undefined {
  if (summary.labels.includes(ref.mailboxId)) return mailboxes.get(ref.mailboxId);
  for (const labelId of summary.labels) {
    const label = mailboxes.get(labelId);
    if (label?.role === "inbox") return label;
  }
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
  | { readonly _tag: "lookUp"; readonly lookup: ArchiveLookup }
  | { readonly _tag: "missing" }
  | { readonly _tag: "rejected" };

/**
 * Accounts Mail gives an Archive the first time something is archived there. Exchange keeps its
 * own Archive, Gmail archives into All Mail, and On My Mac is never given mailboxes.
 */
const MAKES_ARCHIVE = new Set<Account["kind"]>(["icloud", "imap"]);

/**
 * Where to look for an archive the store does not list yet: the path the account's Mailbox
 * Behaviours name, then every name the catalogue knows for an archive. Null when the account is
 * not one Mail makes an archive for.
 */
function archiveLookupFor(
  accountId: Mailbox["accountId"],
  accounts: ReadonlyArray<Account>,
  configuredArchives: ReadonlyMap<Mailbox["accountId"], string>,
): ArchiveLookup | null {
  const kind = accounts.find((account) => account.id === accountId)?.kind;
  if (kind === undefined || !MAKES_ARCHIVE.has(kind)) return null;
  const configured = configuredArchives.get(accountId);
  const names = configured === undefined ? ARCHIVE_NAMES : [configured, ...ARCHIVE_NAMES];
  return { accountId, candidates: [...new Set(names)] };
}

function destinationFor(
  action: Action,
  summary: MessageSummary,
  mailboxes: ReadonlyMap<MailboxId, Mailbox>,
  accounts: ReadonlyArray<Account>,
  configuredArchives: ReadonlyMap<Mailbox["accountId"], string>,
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
      if (mailbox !== undefined) return { _tag: "mailbox", mailbox };
      const lookup =
        role === "archive"
          ? archiveLookupFor(summary.accountId, accounts, configuredArchives)
          : null;
      if (lookup === null) return { _tag: "missing" };
      return { _tag: "lookUp", lookup };
    }
    case "move": {
      const mailbox = mailboxes.get(action.mailboxId);
      if (mailbox === undefined || mailbox.accountId !== summary.accountId)
        return { _tag: "rejected" };
      return { _tag: "mailbox", mailbox };
    }
  }
}

function isGmailAccount(
  accountId: Mailbox["accountId"],
  accounts: ReadonlyArray<Account>,
): boolean {
  return accounts.some((account) => account.id === accountId && account.kind === "gmail");
}

function toScriptMailbox(mailbox: Mailbox, accounts: ReadonlyArray<Account>): ScriptMailbox {
  const account = accounts.find((candidate) => candidate.id === mailbox.accountId);
  return { accountId: mailbox.accountId, path: mailbox.path, isLocal: account?.kind === "local" };
}

/**
 * Whether the store now shows what the action asked for. A move into a Gmail label from the
 * mailbox the message is stored in adds the label and leaves it stored there, so it counts.
 */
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
      if (!isInMailbox(now, planned.destination.id)) return false;
      if (!isInMailbox(now, planned.source.id)) return true;
      return now.mailboxId === planned.source.id && now.mailboxId !== planned.destination.id;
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

/** The archive path a looked-up archive script reports it used, else null. */
function archiveUsed(line: string | undefined): ReadonlyArray<string> | null {
  if (line === undefined || !line.startsWith(`${ARCHIVE_USED} `)) return null;
  const path = line.slice(ARCHIVE_USED.length + 1);
  return path === "" ? null : path.split("/");
}

/** The error number when the script reports it could not make the mailbox, else null. */
function mailboxNotMadeError(line: string | undefined): number | null {
  if (line === undefined || !line.startsWith(`${MAILBOX_NOT_MADE} `)) return null;
  const errorNumber = Number(line.slice(MAILBOX_NOT_MADE.length + 1));
  return Number.isFinite(errorNumber) ? errorNumber : 0;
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

  /** Runs one action script over messages in one mailbox and reads back one result per message. */
  const runScript = Effect.fn("MailControllerReal.runScript")(function* (options: {
    readonly action: Action["_tag"];
    readonly source: Mailbox;
    readonly destination: Mailbox | null;
    readonly messageIds: ReadonlyArray<string>;
    readonly accounts: ReadonlyArray<Account>;
    readonly when: Effect.Effect<boolean> | undefined;
    readonly lookup: ArchiveLookup | null;
    /** Told the archive a looked-up archive script used. */
    readonly onArchiveUsed?: (path: ReadonlyArray<string>) => void;
  }) {
    let destination: ScriptMailbox | null = null;
    if (options.lookup === null && options.destination !== null && options.action !== "trash") {
      destination = toScriptMailbox(options.destination, options.accounts);
    }
    const script = messageActionScript({
      action: options.action,
      source: toScriptMailbox(options.source, options.accounts),
      messageIds: options.messageIds,
      destination,
      archiveLookup: options.lookup,
    });
    const timeoutMillis =
      SCRIPT_BASE_TIMEOUT_MILLIS + SCRIPT_TIMEOUT_PER_MESSAGE_MILLIS * options.messageIds.length;
    const reply = yield* scripting.run(
      script,
      options.when === undefined ? { timeoutMillis } : { timeoutMillis, when: options.when },
    );
    const allLines = reply.split("\n");
    const notMade = mailboxNotMadeError(allLines[0]);
    if (notMade !== null) {
      const reason = reasonForErrorNumber(notMade);
      if (reason === "automationDenied" || reason === "mailNotRunning") {
        return yield* new MailScriptError({ script: script.name, reason, errorNumber: notMade });
      }
      yield* Effect.logWarning(`Mail could not make the archive mailbox (error ${notMade}).`);
      return options.messageIds.map((): MessageActionFailureReason => "noMailbox");
    }
    const usedArchive = archiveUsed(allLines[0]);
    if (options.lookup !== null && usedArchive !== null) options.onArchiveUsed?.(usedArchive);
    const lines = options.lookup === null ? allLines : allLines.slice(1);
    const fatal = fatalLineError(lines);
    if (fatal !== undefined) {
      return yield* new MailScriptError({
        script: script.name,
        reason: reasonForErrorNumber(fatal),
        errorNumber: fatal,
      });
    }
    return options.messageIds.map((_messageId, position) => outcomeForLine(lines[position]));
  });

  const runGroup = Effect.fn("MailControllerReal.runGroup")(function* (
    action: Action,
    group: ScriptGroup,
    accounts: ReadonlyArray<Account>,
    when: Effect.Effect<boolean> | undefined,
  ) {
    let archivePath: ReadonlyArray<string> | null = null;
    const results = yield* runScript({
      action: action._tag,
      source: group.source,
      destination: group.destination,
      messageIds: group.messages.map((planned) => planned.summary.id),
      accounts,
      when,
      lookup: group.lookup,
      onArchiveUsed: (path) => {
        archivePath = path;
      },
    });
    const groupResult: GroupResult = group.messages.map((planned, position) => ({
      planned,
      result: results[position] ?? "rejected",
      ...(archivePath === null ? {} : { archivePath }),
    }));
    return groupResult;
  });

  /** Waits until the store shows each message in `mailbox`, and returns it as it is there. */
  const awaitIn = Effect.fn("MailControllerReal.awaitIn")(function* (
    planned: ReadonlyArray<PlannedMessage>,
    mailbox: Mailbox,
    timeoutMillis: number,
  ) {
    const found = new Map<number, MessageSummary>();
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMillis;
    for (;;) {
      const pending = planned.filter((entry) => !found.has(entry.index));
      if (pending.length === 0) break;
      const lookups = pending.map((entry) => ({ ...entry.ref, mailboxId: mailbox.id }));
      const resolved = yield* store.resolveMessages(lookups);
      pending.forEach((entry, position) => {
        const now = resolved[position] ?? Option.none();
        if (Option.isSome(now) && now.value.mailboxId === mailbox.id) {
          found.set(entry.index, now.value);
        }
      });
      if ((yield* Clock.currentTimeMillis) >= deadline) break;
      yield* Effect.sleep(CONFIRM_POLL_INTERVAL);
    }
    return found;
  });

  /** A move out of Trash during a Gmail archive. A timeout or script failure fails each message. */
  const runMoveOutOfTrash = (options: Parameters<typeof runScript>[0]) =>
    runScript(options).pipe(
      Effect.catchTag("MailScriptError", (error) => {
        if (error.reason === "timedOut") {
          return Effect.succeed(
            options.messageIds.map((): MessageActionFailureReason => "timedOut"),
          );
        }
        if (error.reason === "scriptFailed") {
          return Effect.succeed(
            options.messageIds.map((): MessageActionFailureReason => "rejected"),
          );
        }
        return Effect.fail(error);
      }),
    );

  /**
   * Archives Gmail messages the one way Mail can: a move to `[Gmail]/All Mail` keeps the Inbox
   * label, so each message moves to the account's Trash first and from there to All Mail. Its id
   * changes at both steps; the Trash copy is found again by key. It loses its other labels too.
   * When the second move fails, the message is moved back to where it came from; when that fails
   * too, the result says where the message is now.
   */
  const archiveGmailGroup = Effect.fn("MailControllerReal.archiveGmailGroup")(function* (
    group: ScriptGroup,
    trash: Mailbox,
    accounts: ReadonlyArray<Account>,
    when: Effect.Effect<boolean> | undefined,
  ) {
    const outcomes = new Map<number, MessageActionFailureReason | "sent">();
    const toTrash = yield* runScript({
      action: "move",
      source: group.source,
      destination: trash,
      messageIds: group.messages.map((planned) => planned.summary.id),
      accounts,
      when,
      lookup: null,
    });
    const inTrash: Array<PlannedMessage> = [];
    group.messages.forEach((planned, position) => {
      const result = toTrash[position] ?? "rejected";
      if (result === "sent") inTrash.push(planned);
      else outcomes.set(planned.index, result);
    });
    const trashCopies = yield* awaitIn(inTrash, trash, GMAIL_TRASH_TIMEOUT_MILLIS);
    const movable = inTrash.filter((planned) => trashCopies.has(planned.index));
    for (const planned of inTrash) {
      if (trashCopies.has(planned.index)) continue;
      yield* Effect.logWarning("A Gmail message moved to Trash for archiving was not found there.");
      outcomes.set(planned.index, "timedOut");
    }
    const trashIdOf = (planned: PlannedMessage) =>
      trashCopies.get(planned.index)?.id ?? planned.summary.id;
    const leftIn = new Map<number, MessageSummary>();
    if (movable.length > 0 && group.destination !== null) {
      const toAllMail = yield* runMoveOutOfTrash({
        action: "move",
        source: trash,
        destination: group.destination,
        messageIds: movable.map(trashIdOf),
        accounts,
        when: undefined,
        lookup: null,
      });
      const stuckInTrash: Array<PlannedMessage> = [];
      for (const [position, planned] of movable.entries()) {
        const result = toAllMail[position] ?? "rejected";
        if (result !== "sent") stuckInTrash.push(planned);
        outcomes.set(planned.index, result);
      }
      if (stuckInTrash.length > 0) {
        const backHome = yield* runMoveOutOfTrash({
          action: "move",
          source: trash,
          destination: group.source,
          messageIds: stuckInTrash.map(trashIdOf),
          accounts,
          when: undefined,
          lookup: null,
        });
        const notBack = stuckInTrash.filter((_planned, position) => backHome[position] !== "sent");
        if (notBack.length > 0) {
          yield* Effect.logWarning(
            `${notBack.length} Gmail message(s) being archived were left in Trash.`,
          );
          const now = yield* store.resolveMessages(
            notBack.map((planned) => ({
              ...planned.ref,
              id: trashIdOf(planned),
              mailboxId: trash.id,
            })),
          );
          notBack.forEach((planned, position) => {
            const found = now[position] ?? Option.none();
            if (Option.isSome(found)) leftIn.set(planned.index, found.value);
          });
        }
      }
    }
    const groupResult: GroupResult = group.messages.map((planned) => {
      const result = outcomes.get(planned.index) ?? "rejected";
      const now = leftIn.get(planned.index);
      if (now === undefined) return { planned, result };
      return { planned, result, leftIn: now };
    });
    return groupResult;
  });

  const confirm = Effect.fn("MailControllerReal.confirm")(function* (
    action: Action,
    sent: ReadonlyArray<PlannedMessage>,
  ) {
    const confirmed = new Map<number, MessageActionOutcome>();
    const startedAt = yield* Clock.currentTimeMillis;
    const waitsForArchive = sent.some((planned) => planned.archivePath !== null);
    const deadline =
      startedAt + (waitsForArchive ? ARCHIVE_LISTED_TIMEOUT_MILLIS : CONFIRM_TIMEOUT_MILLIS);
    let lastSeen = new Map<number, Option.Option<MessageSummary>>();
    const archives = new Map<number, Mailbox>();
    for (;;) {
      const pending = sent.filter((planned) => !confirmed.has(planned.index));
      if (pending.length === 0) break;
      const unlisted = pending.filter(
        (planned) => planned.archivePath !== null && !archives.has(planned.index),
      );
      if (unlisted.length > 0) {
        const listed = yield* store.listMailboxes;
        for (const planned of unlisted) {
          const archive = listed.find(
            (mailbox) =>
              mailbox.accountId === planned.summary.accountId &&
              mailbox.path.join("/") === planned.archivePath?.join("/"),
          );
          if (archive !== undefined) archives.set(planned.index, archive);
        }
      }
      const checkable = pending.filter(
        (planned) => planned.archivePath === null || archives.has(planned.index),
      );
      const lookups = checkable.map((planned) => {
        const destination = archives.get(planned.index) ?? planned.destination;
        if (destination === null) return planned.ref;
        return { ...planned.ref, mailboxId: destination.id };
      });
      const found = lookups.length === 0 ? [] : yield* store.resolveMessages(lookups);
      checkable.forEach((planned, position) => {
        lastSeen.set(planned.index, found[position] ?? Option.none());
      });
      for (const planned of checkable) {
        const now = lastSeen.get(planned.index) ?? Option.none();
        if (Option.isNone(now)) continue;
        const archive = archives.get(planned.index);
        const settled =
          archive === undefined
            ? isSettled(action, planned, now.value)
            : isInMailbox(now.value, archive.id);
        if (settled) {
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
        isMove(action) &&
        !planned.twoMoves &&
        (Option.isNone(now) || !isInMailbox(now.value, planned.source.id));
      if (leftSource) {
        confirmed.set(planned.index, { _tag: "applied", ref: planned.ref, message: null });
        continue;
      }
      confirmed.set(planned.index, { _tag: "failed", ref: planned.ref, reason: "timedOut" });
    }
    return confirmed;
  });

  const apply = Effect.fn("MailControllerReal.apply")(function* (
    input: MessageActionInput,
    options?: { readonly stillWanted?: Effect.Effect<boolean> },
  ) {
    const when = options?.stillWanted;
    const action = input.action;
    if (scripting.readOnly)
      return yield* new MailControllerUnavailableError({ reason: "readOnly" });
    const mailboxList = yield* store.listMailboxes;
    const mailboxes = new Map(mailboxList.map((mailbox) => [mailbox.id, mailbox]));
    if (action._tag === "move" && !mailboxes.has(action.mailboxId)) {
      return yield* new MailboxNotFoundError({ mailboxId: action.mailboxId });
    }
    const accounts = yield* store.listAccounts;
    const resolved = yield* store.resolveMessages(input.messages);
    const configuredArchives = new Map<Mailbox["accountId"], string>();
    if (action._tag === "archive") {
      const unarchived = new Set<Mailbox["accountId"]>();
      for (const found of resolved) {
        if (Option.isNone(found)) continue;
        const accountId = found.value.accountId;
        if (mailboxWithRole(mailboxes, accountId, "archive") === undefined)
          unarchived.add(accountId);
      }
      for (const accountId of unarchived) {
        const configured = yield* store.configuredArchivePath(accountId);
        if (configured !== null) configuredArchives.set(accountId, configured);
      }
    }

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
      if (input.onlyFromInbox === true && source?.role !== "inbox") {
        outcomes.set(index, { _tag: "failed", ref, reason: "notFound" });
        return;
      }
      const destination = destinationFor(action, summary, mailboxes, accounts, configuredArchives);
      if (destination._tag === "missing") {
        outcomes.set(index, { _tag: "failed", ref, reason: "noMailbox" });
        return;
      }
      if (
        source === undefined ||
        destination._tag === "rejected" ||
        !isScriptableMessageId(summary.id)
      ) {
        outcomes.set(index, { _tag: "failed", ref, reason: "rejected" });
        return;
      }
      const target = destination._tag === "mailbox" ? destination.mailbox : null;
      const lookup = destination._tag === "lookUp" ? destination.lookup : null;
      if (target !== null && target.id === source.id) {
        outcomes.set(index, { _tag: "applied", ref, message: summary });
        return;
      }
      const needsTwoMoves =
        action._tag === "archive" &&
        summary.labels.length > 0 &&
        isGmailAccount(summary.accountId, accounts);
      const via = needsTwoMoves
        ? (mailboxWithRole(mailboxes, summary.accountId, "trash") ?? null)
        : null;
      if (needsTwoMoves && via === null) {
        outcomes.set(index, { _tag: "failed", ref, reason: "noMailbox" });
        return;
      }
      const groupKey = `${source.id}\u0000${target?.id ?? ""}\u0000${lookup === null ? "" : "lookUp"}`;
      const group = groups.get(groupKey) ?? {
        source,
        destination: target,
        lookup,
        messages: [],
        via,
      };
      group.messages.push({
        index,
        ref,
        summary,
        source,
        destination: target,
        lookup,
        archivePath: null,
        twoMoves: via !== null,
      });
      groups.set(groupKey, group);
    });

    if (groups.size > 0) yield* engine.ensureMailRunning;

    const sent: Array<PlannedMessage> = [];
    for (const group of groups.values()) {
      const run =
        group.via === null
          ? runGroup(action, group, accounts, when)
          : archiveGmailGroup(group, group.via, accounts, when);
      const results = yield* run.pipe(
        Effect.catchTag("MailScriptError", (error) => {
          if (error.reason === "skipped") {
            const skippedGroup: GroupResult = group.messages.map((planned) => ({
              planned,
              result: "notFound",
            }));
            return Effect.succeed(skippedGroup);
          }
          if (error.reason === "timedOut" || error.reason === "scriptFailed") {
            const reason: MessageActionFailureReason =
              error.reason === "timedOut" ? "timedOut" : "rejected";
            const failedGroup: GroupResult = group.messages.map((planned) => ({
              planned,
              result: reason,
            }));
            return Effect.succeed(failedGroup);
          }
          return Effect.fail(toControllerUnavailable(error));
        }),
      );
      for (const { planned, result, leftIn, archivePath } of results) {
        if (result === "sent") {
          sent.push(archivePath === undefined ? planned : { ...planned, archivePath });
          continue;
        }
        if (leftIn === undefined) {
          outcomes.set(planned.index, { _tag: "failed", ref: planned.ref, reason: result });
          continue;
        }
        outcomes.set(planned.index, {
          _tag: "failed",
          ref: planned.ref,
          reason: result,
          message: leftIn,
        });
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
