import { MAIL_METHODS, MailRpcGroup } from "@maildust/contracts";
import { SOCKET_PATH } from "@maildust/shared/connectionUrl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { hasLaunchToken } from "./auth/launchToken.ts";
import * as BlockedMail from "./blocking/BlockedMail.ts";
import * as BlockList from "./blocking/BlockList.ts";
import * as ServerConfig from "./config.ts";
import { ServerActivity } from "./serverActivity.ts";
import * as MailEngine from "./engine/MailEngine.ts";
import * as IdentityHistory from "./identity/IdentityHistory.ts";
import { makeDetailWithInsights } from "./insights/detailWithInsights.ts";
import { LocalConnections } from "./localAccess/LocalConnections.ts";
import { LocalActivity } from "./localAccess/LocalActivity.ts";
import { LocalDrafts } from "./localAccess/LocalDrafts.ts";
import { makeNotificationSettingsReader } from "./notifications/notificationSettings.ts";
import * as MailSignatures from "./signatures/MailSignatures.ts";
import * as ScheduledSends from "./send/ScheduledSends.ts";
import * as SendPipeline from "./send/SendPipeline.ts";
import * as MailStore from "./store/MailStore.ts";
import * as MailStoreWatcher from "./store/MailStoreWatcher.ts";
import * as InboxStart from "./inboxStart/InboxStart.ts";
import { makeSettlingApply } from "./settle/settlingApply.ts";
import * as Snoozes from "./snooze/Snoozes.ts";
import * as Triage from "./snooze/Triage.ts";
import * as SenderSweep from "./sweep/SenderSweep.ts";
import * as Themes from "./themes/Themes.ts";
import * as Unsubscriber from "./unsubscribe/Unsubscriber.ts";

const layerHandlers = MailRpcGroup.toLayer(
  Effect.gen(function* () {
    const store = yield* MailStore.MailStore;
    const watcher = yield* MailStoreWatcher.MailStoreWatcher;
    const settlingApply = yield* makeSettlingApply;
    const send = yield* SendPipeline.SendPipeline;
    const scheduledSends = yield* ScheduledSends.ScheduledSends;
    const engine = yield* MailEngine.MailEngine;
    const identities = yield* IdentityHistory.IdentityHistory;
    const unsubscriber = yield* Unsubscriber.Unsubscriber;
    const detailWithInsights = yield* makeDetailWithInsights;
    const signatures = yield* MailSignatures.MailSignatures;
    const sweep = yield* SenderSweep.SenderSweep;
    const triage = yield* Triage.Triage;
    const snoozes = yield* Snoozes.Snoozes;
    const inboxStart = yield* InboxStart.InboxStart;
    const readInboxStart = Effect.gen(function* () {
      const state = yield* inboxStart.state;
      const conversations = yield* triage.allInboxConversations.pipe(
        Effect.orElseSucceed(() => null),
      );
      return { ...state, conversations };
    });
    const readNotificationSettings = yield* makeNotificationSettingsReader;
    const blockList = yield* BlockList.BlockList;
    const blockedMail = yield* BlockedMail.BlockedMail;
    const themes = yield* Themes.Themes;
    const localConnections = yield* LocalConnections;
    const localDrafts = yield* LocalDrafts;
    const localActivity = yield* LocalActivity;
    return MailRpcGroup.of({
      [MAIL_METHODS.engineGetStatus]: () => engine.status,
      [MAIL_METHODS.engineSubscribeStatus]: () => engine.statusChanges,
      [MAIL_METHODS.engineStartMail]: () =>
        engine.ensureMailRunning.pipe(Effect.andThen(engine.status)),
      [MAIL_METHODS.engineShowMail]: () => engine.showMail.pipe(Effect.andThen(engine.status)),
      [MAIL_METHODS.engineHideMail]: () => engine.hideMail.pipe(Effect.andThen(engine.status)),
      [MAIL_METHODS.engineRestartMail]: () =>
        engine.restartMail.pipe(Effect.andThen(engine.status)),
      [MAIL_METHODS.engineReclaimMailMemory]: () => engine.reclaimMailMemory,
      [MAIL_METHODS.engineSetUiBusy]: (input) => engine.setUiBusy(input.busy),
      [MAIL_METHODS.engineCheckMail]: () => engine.checkMail,
      [MAIL_METHODS.accountsList]: () => store.listAccounts,
      [MAIL_METHODS.mailboxesList]: () => store.listMailboxes,
      [MAIL_METHODS.messagesList]: (input) => store.listMessages(input),
      [MAIL_METHODS.messagesCounts]: () => triage.countScopes,
      [MAIL_METHODS.messagesInboxUnread]: () => triage.countInboxUnread,
      [MAIL_METHODS.messagesSearch]: (input) => store.searchMessages(input),
      [MAIL_METHODS.messagesConversation]: (input) => store.getConversation(input),
      [MAIL_METHODS.messagesDetail]: (input) => detailWithInsights(input.message),
      [MAIL_METHODS.messagesSummaries]: (input) =>
        store
          .resolveMessages(input.messages)
          .pipe(Effect.map((items) => items.map(Option.getOrNull))),
      [MAIL_METHODS.messagesAttachment]: (input) =>
        store.getAttachment(input.message, input.attachmentId),
      [MAIL_METHODS.messagesAct]: (input) => settlingApply(input),
      [MAIL_METHODS.sendSubmit]: (input) =>
        send.submit(input).pipe(Effect.tap(() => scheduledSends.attachFollowUp(input))),
      [MAIL_METHODS.sendSubscribeStatus]: (input) => send.statusChanges(input.sendId),
      [MAIL_METHODS.sendSchedule]: (input) => scheduledSends.schedule(input),
      [MAIL_METHODS.sendScheduledList]: () => scheduledSends.list,
      [MAIL_METHODS.sendScheduledCancel]: (input) => scheduledSends.cancel(input.id),
      [MAIL_METHODS.sendScheduledSubscribe]: () => scheduledSends.changes,
      [MAIL_METHODS.changesSubscribe]: () =>
        Stream.merge(watcher.changes, blockedMail.invalidations),
      [MAIL_METHODS.identityHistory]: (input) => identities.history(input),
      [MAIL_METHODS.unsubscribeRun]: (input) => unsubscriber.run(input),
      [MAIL_METHODS.unsubscribeReportPage]: (input) => unsubscriber.reportPage(input),
      [MAIL_METHODS.peopleSearch]: (input) => identities.searchPeople(input),
      [MAIL_METHODS.peopleUsuallyIncluded]: (input) => identities.usuallyIncluded(input),
      [MAIL_METHODS.peopleGreeting]: (input) => identities.greeting(input),
      [MAIL_METHODS.signaturesList]: () => signatures.list,
      [MAIL_METHODS.sweepFindSender]: (input) => sweep.find(input),
      [MAIL_METHODS.conversationsList]: (input) =>
        triage
          .listConversations(input)
          .pipe(Effect.flatMap((page) => blockedMail.hideFromInbox(input, page))),
      [MAIL_METHODS.conversationsSearch]: (input) => triage.searchConversations(input),
      [MAIL_METHODS.notificationsSettings]: (input) => readNotificationSettings(input),
      [MAIL_METHODS.blockedList]: () => blockList.list,
      [MAIL_METHODS.blockedAdd]: (input) => blockList.add(input.address),
      [MAIL_METHODS.blockedRemove]: (input) => blockList.remove(input.address),
      [MAIL_METHODS.snoozeApply]: (input) => snoozes.apply(input).pipe(Effect.as({})),
      [MAIL_METHODS.inboxStartGet]: () => readInboxStart,
      [MAIL_METHODS.inboxStartSet]: (input) =>
        inboxStart.set(input.startsAt).pipe(Effect.andThen(readInboxStart)),
      [MAIL_METHODS.themesList]: () => themes.state,
      [MAIL_METHODS.themesSubscribe]: () => themes.changes,
      [MAIL_METHODS.themesSelect]: (input) => themes.select(input),
      [MAIL_METHODS.themesSetAppearance]: (input) => themes.setAppearance(input),
      [MAIL_METHODS.themesPublish]: (input) => themes.publish(input),
      [MAIL_METHODS.localAccessList]: () => localConnections.list,
      [MAIL_METHODS.localAccessCreate]: (input) => localConnections.create(input.name),
      [MAIL_METHODS.localAccessUpdate]: (input) => localConnections.update(input),
      [MAIL_METHODS.localAccessRevoke]: (input) => localConnections.revoke(input),
      [MAIL_METHODS.localAccessDrafts]: () => localDrafts.requests,
      [MAIL_METHODS.localAccessDraftReport]: (input) => localDrafts.report(input),
      [MAIL_METHODS.localAccessActivity]: () => localActivity.list,
    });
  }),
);

/** Socket-level defect frames would end every pending request on the connection. */
const RPC_SERVER_OPTIONS = {
  disableTracing: true,
  disableFatalDefects: true,
} as const;

/** The RPC socket. An upgrade without this launch's token is refused before any RPC runs. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const serverActivity = yield* ServerActivity;
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    yield* RpcServer.make(MailRpcGroup, RPC_SERVER_OPTIONS).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.forkScoped,
    );
    return HttpRouter.add(
      "GET",
      SOCKET_PATH,
      serverActivity.track(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const url = HttpServerRequest.toURL(request);
          if (Option.isNone(url) || !hasLaunchToken(url.value, Redacted.value(config.token))) {
            return HttpServerResponse.empty({ status: 401 });
          }
          return yield* httpEffect;
        }),
      ),
    );
  }),
).pipe(Layer.provide(layerHandlers), Layer.provide(RpcSerialization.layerJson));
