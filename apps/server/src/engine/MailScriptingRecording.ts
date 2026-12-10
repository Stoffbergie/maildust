import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AccountId,
  ConversationId,
  MailboxId,
  MessageKey,
  type Account,
  type MailboxRole,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as FakeMailData from "../fake/FakeMailData.ts";
import {
  type FakeMailbox,
  type FakeMailState,
  type FakeMessage,
  isoAt,
  mailboxIdFor,
  makeRowId,
  placementIn,
} from "../fake/fakeSeed.ts";
import {
  AppleScriptErrorNumbers,
  MailDidNotQuitError,
  MailScriptError,
  MailScripting,
  type MailScript,
  type MailScriptIntent,
  type ScriptMailbox,
} from "./MailScripting.ts";
import { MAIL_TARGET, quietLauncherCommandText } from "./quietMail.ts";
import {
  ARCHIVE_USED,
  MADE_ARCHIVE_NAME,
  MAILBOX_NOT_MADE,
  MESSAGE_APPLIED,
} from "./scripts/messageActionScripts.ts";
import {
  FAILED_BEFORE_SEND_ERROR,
  SENDER_REJECTED_ERROR,
  keepMailInvisibleScript,
} from "./scripts/sendScripts.ts";

/**
 * Situations the recording backend can play out, chosen with `MAILDUST_RECORDING_SCENARIO` as a
 * comma-separated list.
 */
const SCENARIOS = [
  "mailStopped",
  "launchFails",
  "mailHidden",
  "mailQuiet",
  "mailRefusesQuit",
  "automationDenied",
  "importNeverAppears",
  "sendTimesOut",
  "senderRejected",
  "sendReturnsFalse",
  "sentNeverAppears",
  "archiveOutOfTrashFails",
  "moveOutOfTrashFails",
  "makeMailboxFails",
] as const;
type Scenario = (typeof SCENARIOS)[number];

const RecordedScript = Schema.Struct({
  at: Schema.String,
  name: Schema.String,
  source: Schema.String,
});
const encodeRecordedScript = Schema.encodeEffect(Schema.fromJsonString(RecordedScript));

const LOCAL_ACCOUNT_ID = AccountId.make("on-my-mac");
const LAUNCH_DELAY = "300 millis";
const SENT_COPY_DELAY = "400 millis";
const HANDLER_FAILED_ERROR = -10000;

function isScenario(value: string): value is Scenario {
  return (SCENARIOS as ReadonlyArray<string>).includes(value);
}

function samePath(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function findMailbox(state: FakeMailState, mailbox: ScriptMailbox): FakeMailbox | undefined {
  return state.mailboxes.find(
    (candidate) =>
      samePath(candidate.path, mailbox.path) &&
      (mailbox.isLocal
        ? candidate.accountId === LOCAL_ACCOUNT_ID
        : candidate.accountId === mailbox.accountId),
  );
}

function findLocalMailbox(
  state: FakeMailState,
  path: ReadonlyArray<string>,
): FakeMailbox | undefined {
  return findMailbox(state, { accountId: LOCAL_ACCOUNT_ID, path, isLocal: true });
}

function mailboxByRole(state: FakeMailState, accountId: AccountId, role: MailboxRole) {
  return state.mailboxes.find(
    (mailbox) => mailbox.accountId === accountId && mailbox.role === role,
  );
}

function isIn(message: FakeMessage, mailboxId: MailboxId): boolean {
  return message.summary.mailboxId === mailboxId || message.summary.labels.includes(mailboxId);
}

function messagesIn(state: FakeMailState, mailboxId: MailboxId): ReadonlyArray<FakeMessage> {
  return [...state.messages.values()].filter((message) => isIn(message, mailboxId));
}

type MessageActionIntent = Extract<MailScriptIntent, { _tag: "messageAction" }>;

function flagsAfter(
  action: "markRead" | "markUnread" | "flag" | "unflag",
  summary: FakeMessage["summary"],
): { readonly isRead: boolean; readonly isFlagged: boolean } {
  switch (action) {
    case "markRead":
      return { isRead: true, isFlagged: summary.isFlagged };
    case "markUnread":
      return { isRead: false, isFlagged: summary.isFlagged };
    case "flag":
      return { isRead: summary.isRead, isFlagged: true };
    case "unflag":
      return { isRead: summary.isRead, isFlagged: false };
  }
}

function destinationFor(
  state: FakeMailState,
  intent: MessageActionIntent,
  accountId: AccountId,
): FakeMailbox | undefined {
  if (intent.action === "trash") return mailboxByRole(state, accountId, "trash");
  if (intent.destination === null) return undefined;
  return findMailbox(state, intent.destination);
}

function unfoldHeaders(raw: string): Map<string, string> {
  const headerBlock = raw.split("\n\n")[0] ?? "";
  const headers = new Map<string, string>();
  let lastName = "";
  for (const line of headerBlock.split("\n")) {
    if (line.startsWith("From ")) continue;
    if (/^[ \t]/.test(line) && lastName !== "") {
      headers.set(lastName, `${headers.get(lastName) ?? ""} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    lastName = line.slice(0, colon).toLowerCase();
    headers.set(lastName, line.slice(colon + 1).trim());
  }
  return headers;
}

function nextImportFolder(state: FakeMailState): string {
  const taken = new Set(
    state.mailboxes
      .filter((mailbox) => mailbox.accountId === LOCAL_ACCOUNT_ID)
      .map((mailbox) => mailbox.path[0]),
  );
  if (!taken.has("Import")) return "Import";
  let suffix = 2;
  while (taken.has(`Import-${suffix}`)) suffix += 1;
  return `Import-${suffix}`;
}

function copyOf(
  state: FakeMailState,
  message: FakeMessage,
  rowId: number,
  mailbox: FakeMailbox,
  nowMillis: number,
): FakeMessage {
  const placement = placementIn(state, mailbox);
  return {
    ...message,
    summary: {
      ...message.summary,
      id: makeRowId(rowId),
      accountId: mailbox.accountId,
      mailboxId: placement.mailboxId,
      receivedAt: isoAt(nowMillis),
      isRead: true,
      labels: placement.labels,
    },
  };
}

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;
  const fileSystem = yield* FileSystem.FileSystem;
  const layerScope = yield* Effect.scope;
  const scenarioText = yield* Config.String("MAILDUST_RECORDING_SCENARIO").pipe(
    Config.withDefault(""),
  );
  const recordFile = yield* Config.option(Config.String("MAILDUST_RECORDING_FILE"));
  const scenarios = new Set(
    scenarioText
      .split(",")
      .map((value) => value.trim())
      .filter(isScenario),
  );
  const has = (scenario: Scenario) => scenarios.has(scenario);
  const refusesMoveOutOfTrash = (source: FakeMailbox, destination: FakeMailbox) =>
    source.role === "trash" &&
    (has("moveOutOfTrashFails") ||
      (has("archiveOutOfTrashFails") && destination.role === "archive"));
  const mailApp = yield* Ref.make({
    running: !has("mailStopped"),
    hidden: has("mailHidden"),
    quiet: has("mailQuiet"),
    viewerMinimised: false,
  });
  yield* Effect.logInfo(
    `Scripting is recorded, not sent to Mail. Scenarios: ${[...scenarios].join(", ") || "none"}.`,
  );

  const record = Effect.fn("MailScriptingRecording.record")(function* (
    name: string,
    source: string,
  ) {
    yield* Effect.logInfo(`Recorded Mail script ${name}.`);
    if (Option.isNone(recordFile)) return;
    const entry = yield* encodeRecordedScript({
      at: isoAt(yield* Clock.currentTimeMillis),
      name,
      source,
    }).pipe(Effect.orDie);
    yield* fileSystem
      .writeFileString(recordFile.value, `${entry}\n`, { flag: "a" })
      .pipe(Effect.orDie);
  });

  const scriptFailure = (
    script: MailScript,
    reason: MailScriptError["reason"],
    errorNumber: number | null,
  ) => new MailScriptError({ script: script.name, reason, errorNumber });

  const applyMessageAction = (intent: MessageActionIntent) =>
    data.modify((original) => {
      const lookedUp = archiveFor(original, intent);
      if (lookedUp === "notMade") {
        return [`${MAILBOX_NOT_MADE} ${HANDLER_FAILED_ERROR}`, original, undefined] as const;
      }
      const state =
        lookedUp === null || !lookedUp.made
          ? original
          : { ...original, mailboxes: [...original.mailboxes, lookedUp.chosen] };
      const sourceMailbox = findMailbox(state, intent.source);
      const messages = new Map(state.messages);
      let nextRowId = state.nextRowId;
      const touchedMailboxes: Array<MailboxId> = [];
      const touchedIds: Array<FakeMessage["summary"]["id"]> = [];
      const removedIds: Array<FakeMessage["summary"]["id"]> = [];
      const touchedKeys: Array<MessageKey> = [];
      const outcomes = intent.messageIds.map((messageId) => {
        const message = messages.get(makeRowId(Number(messageId)));
        if (
          sourceMailbox === undefined ||
          message === undefined ||
          !isIn(message, sourceMailbox.id)
        ) {
          return String(AppleScriptErrorNumbers.noSuchObject);
        }
        touchedKeys.push(message.summary.key);
        touchedMailboxes.push(message.summary.mailboxId, ...message.summary.labels);
        const summary = message.summary;
        switch (intent.action) {
          case "markRead":
          case "markUnread":
          case "flag":
          case "unflag": {
            const flags = flagsAfter(intent.action, summary);
            messages.set(summary.id, { ...message, summary: { ...summary, ...flags } });
            touchedIds.push(summary.id);
            return MESSAGE_APPLIED;
          }
          case "trash":
          case "archive":
          case "move": {
            const destination =
              lookedUp?.chosen ?? destinationFor(state, intent, summary.accountId);
            if (destination === undefined) return String(AppleScriptErrorNumbers.noSuchObject);
            if (refusesMoveOutOfTrash(sourceMailbox, destination)) {
              return String(HANDLER_FAILED_ERROR);
            }
            const moved: FakeMessage = {
              ...message,
              summary: {
                ...summary,
                id: makeRowId(nextRowId),
                mailboxId: destination.id,
                labels: [],
              },
            };
            nextRowId += 1;
            messages.delete(summary.id);
            messages.set(moved.summary.id, moved);
            removedIds.push(summary.id);
            touchedIds.push(moved.summary.id);
            touchedMailboxes.push(destination.id);
            return MESSAGE_APPLIED;
          }
        }
      });
      const change =
        touchedKeys.length === 0
          ? undefined
          : {
              mailboxIds: touchedMailboxes,
              messageIds: touchedIds,
              removedMessageIds: removedIds,
              messageKeys: touchedKeys,
            };
      const lines =
        lookedUp === null
          ? outcomes
          : [`${ARCHIVE_USED} ${lookedUp.chosen.path.join("/")}`, ...outcomes];
      return [lines.join("\n"), { ...state, messages, nextRowId }, change] as const;
    });

  /**
   * The archive a looked-up archive script settles into, as Mail would find it: the first
   * candidate path the account has, else an "Archive" made for it, or `notMade` when the scenario
   * refuses to make one. Null for a script that names its destination.
   */
  const archiveFor = (
    state: FakeMailState,
    intent: MessageActionIntent,
  ): { readonly chosen: FakeMailbox; readonly made: boolean } | "notMade" | null => {
    const lookup = intent.archiveLookup;
    if (lookup === null) return null;
    for (const candidate of lookup.candidates) {
      const found = findMailbox(state, {
        accountId: lookup.accountId,
        path: candidate.split("/"),
        isLocal: false,
      });
      if (found !== undefined) return { chosen: found, made: false };
    }
    if (has("makeMailboxFails")) return "notMade";
    return {
      chosen: {
        id: mailboxIdFor(lookup.accountId, [MADE_ARCHIVE_NAME]),
        accountId: lookup.accountId,
        path: [MADE_ARCHIVE_NAME],
        displayName: MADE_ARCHIVE_NAME,
        role: "archive",
      },
      made: true,
    };
  };

  const importPackage = Effect.fn("MailScriptingRecording.importPackage")(function* (
    packagePath: string,
  ) {
    const raw = yield* fileSystem.readFileString(`${packagePath}/mbox`).pipe(Effect.orDie);
    if (has("importNeverAppears")) return "";
    const headers = unfoldHeaders(raw);
    const nowMillis = yield* Clock.currentTimeMillis;
    const name =
      packagePath
        .split("/")
        .at(-1)
        ?.replace(/\.mbox$/, "") ?? "Import";
    yield* data.modify((state) => {
      const localAccount: Account = {
        id: LOCAL_ACCOUNT_ID,
        name: "On My Mac",
        kind: "local",
        identities: [],
      };
      const accounts = state.accounts.some((account) => account.id === LOCAL_ACCOUNT_ID)
        ? state.accounts
        : [...state.accounts, localAccount];
      const path = [nextImportFolder(state), name];
      const mailbox: FakeMailbox = {
        id: MailboxId.make(`${LOCAL_ACCOUNT_ID}/${path.map(encodeURIComponent).join("/")}`),
        accountId: LOCAL_ACCOUNT_ID,
        path,
        displayName: name,
        role: "other",
      };
      const rowId = state.nextRowId;
      const key = MessageKey.make(headers.get("message-id") ?? `<imported-${rowId}>`);
      const message: FakeMessage = {
        bodyDownloaded: true,
        summary: {
          id: makeRowId(rowId),
          key,
          conversationId: ConversationId.make(`conv-import-${rowId}`),
          accountId: LOCAL_ACCOUNT_ID,
          mailboxId: mailbox.id,
          subject: headers.get("subject") ?? "",
          from: { name: null, address: headers.get("from") ?? "unknown@localhost" },
          receivedAt: isoAt(nowMillis),
          snippet: "",
          isRead: true,
          isFlagged: false,
          hasAttachments: /multipart\/mixed/i.test(headers.get("content-type") ?? ""),
          labels: [],
        },
        sentAt: isoAt(nowMillis),
        to: [],
        cc: [],
        replyTo: [],
        replyHeaders: {
          messageId: key,
          inReplyTo: headers.get("in-reply-to") ?? null,
          references: (headers.get("references") ?? "")
            .split(/\s+/)
            .filter((value) => value !== ""),
        },
        html: "",
        text: "",
        attachments: [],
      };
      const messages = new Map(state.messages);
      messages.set(message.summary.id, message);
      return [
        undefined,
        {
          ...state,
          accounts,
          mailboxes: [...state.mailboxes, mailbox],
          messages,
          nextRowId: rowId + 1,
        },
        {
          accountsChanged: accounts !== state.accounts,
          mailboxIds: [mailbox.id],
          messageIds: [message.summary.id],
          messageKeys: [key],
        },
      ] as const;
    });
    return "";
  });

  const fileSentCopy = Effect.fn("MailScriptingRecording.fileSentCopy")(function* (
    imported: FakeMessage,
    accountId: AccountId,
  ) {
    yield* Effect.sleep(SENT_COPY_DELAY);
    const nowMillis = yield* Clock.currentTimeMillis;
    yield* data.modify((state) => {
      const sent = mailboxByRole(state, accountId, "sent");
      if (sent === undefined) return [undefined, state, undefined] as const;
      const copy = copyOf(state, imported, state.nextRowId, sent, nowMillis);
      const messages = new Map(state.messages);
      messages.set(copy.summary.id, copy);
      return [
        undefined,
        { ...state, messages, nextRowId: state.nextRowId + 1 },
        {
          mailboxIds: [sent.id, copy.summary.mailboxId],
          messageIds: [copy.summary.id],
          messageKeys: [copy.summary.key],
        },
      ] as const;
    });
  });

  const redirectAndSend = Effect.fn("MailScriptingRecording.redirectAndSend")(function* (
    script: MailScript,
    intent: Extract<MailScriptIntent, { _tag: "redirectAndSend" }>,
  ) {
    const state = yield* data.read;
    const mailbox = findLocalMailbox(state, intent.importedPath);
    const imported = mailbox === undefined ? undefined : messagesIn(state, mailbox.id)[0];
    if (imported === undefined) {
      return yield* scriptFailure(script, "scriptFailed", FAILED_BEFORE_SEND_ERROR);
    }
    if (has("sendTimesOut")) {
      yield* Effect.sleep("200 millis");
      return yield* scriptFailure(script, "timedOut", null);
    }
    if (has("senderRejected"))
      return yield* scriptFailure(script, "scriptFailed", SENDER_REJECTED_ERROR);
    yield* Ref.update(mailApp, (app) => ({ ...app, hidden: false }));
    if (has("sendReturnsFalse")) return `false sender=${intent.sender}`;
    if (!has("sentNeverAppears"))
      yield* fileSentCopy(imported, intent.accountId).pipe(Effect.forkIn(layerScope));
    return `true sender=${intent.sender}`;
  });

  const deleteImported = (path: ReadonlyArray<string>) =>
    data.modify((state) => {
      const mailbox = findLocalMailbox(state, path);
      const imported = mailbox === undefined ? undefined : messagesIn(state, mailbox.id)[0];
      if (mailbox === undefined || imported === undefined) {
        return [String(AppleScriptErrorNumbers.noSuchObject), state, undefined] as const;
      }
      const messages = new Map(state.messages);
      messages.delete(imported.summary.id);
      return [
        "",
        { ...state, messages },
        {
          mailboxIds: [mailbox.id],
          removedMessageIds: [imported.summary.id],
          messageKeys: [imported.summary.key],
        },
      ] as const;
    });

  const keepMailInvisible = Ref.modify(mailApp, (app) => {
    const outOfSight = app.hidden || app.quiet;
    if (!outOfSight || app.viewerMinimised) return ["0", app] as const;
    return ["1", { ...app, viewerMinimised: true }] as const;
  });

  const run = Effect.fn("MailScriptingRecording.run")(function* (
    script: MailScript,
    options?: { readonly when?: Effect.Effect<boolean> },
  ) {
    if (options?.when !== undefined && !(yield* options.when)) {
      return yield* scriptFailure(script, "skipped", null);
    }
    yield* record(script.name, script.source);
    const app = yield* Ref.get(mailApp);
    if (!app.running) return yield* scriptFailure(script, "mailNotRunning", null);
    if (has("automationDenied")) {
      return yield* scriptFailure(
        script,
        "automationDenied",
        AppleScriptErrorNumbers.eventNotPermitted,
      );
    }
    const intent = script.intent;
    switch (intent._tag) {
      case "messageAction":
        return yield* applyMessageAction(intent);
      case "importMailbox":
        return yield* importPackage(intent.packagePath);
      case "closeMailViewers":
        return "0";
      case "keepMailInvisible":
        return yield* keepMailInvisible;
      case "checkForNewMail":
        return "";
      case "redirectAndSend":
        return yield* redirectAndSend(script, intent);
      case "deleteImported": {
        const reply = yield* deleteImported(intent.importedPath);
        if (reply !== "") return yield* scriptFailure(script, "scriptFailed", Number(reply));
        return reply;
      }
      case "deleteAutosavedDrafts":
        return "0";
    }
  });

  const processState = Effect.map(Ref.get(mailApp), (app) => ({
    running: app.running,
    hidden: app.hidden,
    quiet: app.running && app.quiet,
    pid: null,
  }));

  const launchHidden = Effect.gen(function* () {
    yield* record("launchHidden", quietLauncherCommandText("start", MAIL_TARGET));
    if (has("launchFails")) return;
    yield* Effect.sleep(LAUNCH_DELAY).pipe(
      Effect.andThen(
        Ref.update(mailApp, (app) => ({ ...app, running: true, hidden: true, quiet: true })),
      ),
      Effect.forkIn(layerScope),
    );
  });

  const keepMailOutOfSight = Effect.fn("MailScriptingRecording.keepMailOutOfSight")(function* () {
    const app = yield* Ref.get(mailApp);
    const outOfSight = app.hidden || app.quiet;
    if (!outOfSight) return "0";
    return yield* run(keepMailInvisibleScript());
  });

  const showMail = Effect.gen(function* () {
    yield* record("showMail", "open -b com.apple.mail");
    yield* Ref.update(mailApp, (app) => ({ ...app, running: true, hidden: false, quiet: false }));
  });

  const hideMail = Effect.gen(function* () {
    const app = yield* Ref.get(mailApp);
    if (!app.running || app.quiet) return;
    yield* record("hideMail", quietLauncherCommandText("quit", MAIL_TARGET));
    if (has("mailRefusesQuit")) return yield* new MailDidNotQuitError();
    yield* Ref.update(mailApp, (current) => ({ ...current, running: false }));
    yield* record("launchHidden", quietLauncherCommandText("start", MAIL_TARGET));
    yield* Ref.update(mailApp, (current) => ({
      ...current,
      running: true,
      hidden: true,
      quiet: true,
      viewerMinimised: false,
    }));
  });

  const restartMailQuietly = Effect.gen(function* () {
    const app = yield* Ref.get(mailApp);
    if (app.running) {
      yield* record("restartMail", quietLauncherCommandText("quit", MAIL_TARGET));
      if (has("mailRefusesQuit")) return yield* new MailDidNotQuitError();
      yield* Ref.update(mailApp, (current) => ({ ...current, running: false }));
    }
    yield* record("launchHidden", quietLauncherCommandText("start", MAIL_TARGET));
    yield* Ref.update(mailApp, (current) => ({
      ...current,
      running: true,
      hidden: true,
      quiet: true,
      viewerMinimised: false,
    }));
  });

  const automationAccess = Effect.map(Ref.get(mailApp), (app) => {
    if (!app.running) return "unknown";
    return has("automationDenied") ? "denied" : "allowed";
  });

  return MailScripting.of({
    run,
    processState,
    launchHidden,
    keepMailOutOfSight,
    showMail,
    hideMail,
    restartMailQuietly,
    optimizeQuietMail: Effect.succeed(0),
    restoreMailQoS: Effect.fn("MailScriptingRecording.restoreMailQoS")(() => Effect.void),
    watchLifecycle: () => Stream.empty,
    readFootprintBytes: Effect.fn("MailScriptingRecording.readFootprintBytes")(() =>
      Effect.succeed(null),
    ),
    idleEvents: Stream.empty,
    automationAccess,
    readOnly: false,
  });
});

/**
 * Captures every script instead of sending it, answers as Mail would, and plays the effect onto
 * the fake mailbox so the real controller and send pipeline can be driven end to end.
 */
export const layer = Layer.effect(MailScripting, make).pipe(
  Layer.provide(FakeMailData.layer),
  Layer.provide(NodeServices.layer),
);
