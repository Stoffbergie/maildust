import {
  MailControllerUnavailableError,
  SendId,
  UnsubscribeAttemptId,
  type Account,
  type AccountId,
  type MessageDetail,
  type UnsubscribeFailureReason,
  type UnsubscribeInput,
  type UnsubscribeMethod,
  type UnsubscribeMethodKind,
  type UnsubscribeOutcome,
  type UnsubscribeReportPageInput,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as ServerConfig from "../config.ts";
import { layerHttpClient, onlyPublicHosts } from "../net/publicHosts.ts";
import * as SendPipeline from "../send/SendPipeline.ts";
import * as MailStore from "../store/MailStore.ts";
import { type LedgerEntry, UnsubscribeLedger } from "./UnsubscribeLedger.ts";
import * as Unsubscriber from "./Unsubscriber.ts";

const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";
const ONE_CLICK_TIMEOUT = "10 seconds";
const SEND_ACCEPT_TIMEOUT = "60 seconds";
const ATTEMPT_LIFETIME_MILLIS = 10 * 60 * 1000;
/** Lists may take this long to act on an unsubscribe; mail from them after that means it failed. */
const LIST_GRACE_MILLIS = 10 * 24 * 60 * 60 * 1000;

/** Who unsubscribes: the list, the account that received it and the address it was sent to. */
interface Plan {
  readonly listKey: string;
  readonly messageKey: string;
  readonly accountId: AccountId;
  /** The address on the receiving account to send an unsubscribe email from, if it has one. */
  readonly fromAddress: string | null;
  /** The address the newsletter was sent to, the only thing a page may be given. */
  readonly address: string | null;
}

interface PageAttempt {
  readonly plan: Plan;
  readonly url: string;
  readonly remaining: ReadonlyArray<UnsubscribeMethod>;
  readonly startedAtMillis: number;
}

type MethodResult =
  | { readonly _tag: "done" }
  | { readonly _tag: "failed"; readonly reason: UnsubscribeFailureReason };

const DONE: MethodResult = { _tag: "done" };

function failed(reason: UnsubscribeFailureReason): MethodResult {
  return { _tag: "failed", reason };
}

function lower(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * What the ledger files an unsubscribe under: the list and the account subscribed to it, so
 * leaving a list on one account leaves the same list on another account still to do.
 */
function subscriptionKey(detail: MessageDetail, listKey: string): string {
  return `${listKey}|${detail.summary.accountId}`;
}

function planFor(detail: MessageDetail, accounts: ReadonlyArray<Account>, listKey: string): Plan {
  const account = accounts.find((candidate) => candidate.id === detail.summary.accountId);
  const accountAddresses = new Set(
    (account?.identities ?? []).map((identity) => lower(identity.address)),
  );
  const ownAddresses = new Set(
    accounts
      .flatMap((candidate) => candidate.identities)
      .map((identity) => lower(identity.address)),
  );
  const recipients = [...detail.to, ...detail.cc, ...detail.bcc];
  const sentToAccount = recipients.find((recipient) =>
    accountAddresses.has(lower(recipient.address)),
  );
  const sentToUser =
    sentToAccount ?? recipients.find((recipient) => ownAddresses.has(lower(recipient.address)));
  const primary = account?.identities[0]?.address ?? null;
  return {
    listKey,
    messageKey: detail.summary.key,
    accountId: detail.summary.accountId,
    fromAddress: sentToAccount?.address ?? primary,
    address: sentToUser?.address ?? primary ?? recipients[0]?.address ?? null,
  };
}

/** A ledger entry still stands unless the list kept writing well after it. */
function stillStands(entry: LedgerEntry, receivedAt: string): boolean {
  const unsubscribedAt = Date.parse(entry.at);
  const received = Date.parse(receivedAt);
  if (Number.isNaN(unsubscribedAt) || Number.isNaN(received)) return true;
  return received <= unsubscribedAt + LIST_GRACE_MILLIS;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* MailStore.MailStore;
  const send = yield* SendPipeline.SendPipeline;
  const ledger = yield* UnsubscribeLedger;
  const httpClient = onlyPublicHosts(yield* HttpClient.HttpClient);
  const random = yield* SecureRandom.SecureRandom;
  const attempts = yield* Ref.make(new Map<UnsubscribeAttemptId, PageAttempt>());

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const finish = Effect.fn("Unsubscriber.finish")(function* (
    plan: Plan,
    method: UnsubscribeMethodKind,
  ) {
    const at = yield* nowIso;
    yield* ledger.record({ listKey: plan.listKey, method, at });
    yield* Effect.logInfo(`Unsubscribed from a list by ${method}.`);
    const outcome: UnsubscribeOutcome = { _tag: "done", method, alreadyDone: false, at };
    return outcome;
  });

  /**
   * RFC 8058: a POST of the fixed form body, with no cookies and nothing about the user, to a
   * public HTTPS address only. A redirect in answer counts as taken and is not followed.
   */
  const postOneClick = Effect.fn("Unsubscriber.postOneClick")(function* (url: string) {
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyText(ONE_CLICK_BODY, "application/x-www-form-urlencoded"),
    );
    return yield* httpClient.execute(request).pipe(
      Effect.timeout(ONE_CLICK_TIMEOUT),
      Effect.map((response) => (response.status < 400 ? DONE : failed("rejected"))),
      Effect.catchTags({
        TimeoutError: () => Effect.succeed(failed("timedOut")),
        HttpClientError: () => Effect.succeed(failed("unreachable")),
        NotPublicHostError: () => Effect.succeed(failed("unreachable")),
      }),
    );
  });

  /** Sends the email the header asks for, from the account that received the newsletter. */
  const sendEmail = Effect.fn("Unsubscriber.sendEmail")(function* (
    plan: Plan,
    method: Extract<UnsubscribeMethod, { _tag: "email" }>,
  ) {
    if (plan.fromAddress === null) return failed("sendFailed");
    const sendId = SendId.make(`unsubscribe:${plan.listKey}:${plan.messageKey}`);
    const submitted = yield* send
      .submit({
        sendId,
        draft: {
          accountId: plan.accountId,
          fromAddress: plan.fromAddress,
          to: [{ name: null, address: method.address }],
          cc: [],
          bcc: [],
          subject: method.subject,
          html: null,
          text: method.body,
          attachments: [],
          replyContext: null,
        },
      })
      .pipe(Effect.result);
    if (submitted._tag === "Failure") return failed("sendFailed");
    const settled = yield* send.statusChanges(sendId).pipe(
      Stream.filter((status) => {
        const tag = status.state._tag;
        return (
          tag !== "queued" && tag !== "building" && tag !== "handingToMail" && tag !== "sending"
        );
      }),
      Stream.runHead,
      Effect.timeout(SEND_ACCEPT_TIMEOUT),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isNone(settled)) return failed("sendFailed");
    const tag = settled.value.state._tag;
    if (tag === "accepted" || tag === "delivered" || tag === "unconfirmed") return DONE;
    return failed("sendFailed");
  });

  /** Tries each method in turn until one finishes, or hands the page method to the client. */
  const tryMethods = Effect.fn("Unsubscriber.tryMethods")(function* (
    plan: Plan,
    methods: ReadonlyArray<UnsubscribeMethod>,
    canRunPage: boolean,
    earlierFailure: UnsubscribeFailureReason | null,
  ) {
    let lastFailure = earlierFailure;
    for (const [position, method] of methods.entries()) {
      switch (method._tag) {
        case "oneClick": {
          const result = yield* postOneClick(method.url);
          if (result._tag === "done") return yield* finish(plan, "oneClick");
          lastFailure = result.reason;
          break;
        }
        case "email": {
          const result = yield* sendEmail(plan, method);
          if (result._tag === "done") return yield* finish(plan, "email");
          lastFailure = result.reason;
          break;
        }
        case "page": {
          if (!canRunPage || plan.address === null) {
            const outcome: UnsubscribeOutcome = {
              _tag: "needsYou",
              reason: "openPage",
              url: method.url,
            };
            return outcome;
          }
          const attemptId = UnsubscribeAttemptId.make(yield* random.uuidV4());
          const startedAtMillis = yield* Clock.currentTimeMillis;
          const attempt: PageAttempt = {
            plan,
            url: method.url,
            remaining: methods.slice(position + 1),
            startedAtMillis,
          };
          yield* Ref.update(attempts, (known) => {
            const next = new Map<UnsubscribeAttemptId, PageAttempt>();
            for (const [id, entry] of known) {
              if (startedAtMillis - entry.startedAtMillis < ATTEMPT_LIFETIME_MILLIS)
                next.set(id, entry);
            }
            return next.set(attemptId, attempt);
          });
          const outcome: UnsubscribeOutcome = {
            _tag: "runPage",
            attemptId,
            url: method.url,
            address: plan.address,
          };
          return outcome;
        }
      }
    }
    const outcome: UnsubscribeOutcome = { _tag: "failed", reason: lastFailure ?? "nothingOffered" };
    return outcome;
  });

  const run = Effect.fn("Unsubscriber.run")(function* (
    input: UnsubscribeInput,
    options: { readonly canSend: boolean } = { canSend: true },
  ) {
    if (config.scripting === "readonly") {
      return yield* new MailControllerUnavailableError({ reason: "readOnly" });
    }
    const detail = yield* store.getMessageDetail(input.message);
    const offer = detail.unsubscribe;
    if (offer === undefined) {
      const nothing: UnsubscribeOutcome = { _tag: "failed", reason: "nothingOffered" };
      return nothing;
    }
    const listKey = subscriptionKey(detail, offer.listKey);
    const known = yield* ledger.find(listKey);
    if (Option.isSome(known) && stillStands(known.value, detail.summary.receivedAt)) {
      const already: UnsubscribeOutcome = {
        _tag: "done",
        method: known.value.method,
        alreadyDone: true,
        at: known.value.at,
      };
      return already;
    }
    const accounts = yield* store.listAccounts;
    const plan = planFor(detail, accounts, listKey);
    const methods = options.canSend
      ? offer.methods
      : offer.methods.filter((method) => method._tag !== "email");
    return yield* tryMethods(plan, methods, input.canRunPage, null);
  });

  const reportPage = Effect.fn("Unsubscriber.reportPage")(function* (
    input: UnsubscribeReportPageInput,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const attempt = yield* Ref.modify(attempts, (known) => {
      const found = known.get(input.attemptId);
      const next = new Map(known);
      next.delete(input.attemptId);
      return [found, next] as const;
    });
    if (attempt === undefined || now - attempt.startedAtMillis >= ATTEMPT_LIFETIME_MILLIS) {
      const expired: UnsubscribeOutcome = { _tag: "failed", reason: "expired" };
      return expired;
    }
    switch (input.result._tag) {
      case "done":
        return yield* finish(attempt.plan, "page");
      case "needsYou": {
        const outcome: UnsubscribeOutcome = {
          _tag: "needsYou",
          reason: input.result.reason,
          url: attempt.url,
        };
        return outcome;
      }
      case "failed":
        return yield* tryMethods(attempt.plan, attempt.remaining, true, input.result.reason);
    }
  });

  const annotate = Effect.fn("Unsubscriber.annotate")(function* (detail: MessageDetail) {
    const offer = detail.unsubscribe;
    if (offer === undefined) return detail;
    const known = yield* ledger.find(subscriptionKey(detail, offer.listKey));
    if (Option.isNone(known) || !stillStands(known.value, detail.summary.receivedAt)) return detail;
    const annotated: MessageDetail = {
      ...detail,
      unsubscribe: { ...offer, unsubscribedAt: known.value.at },
    };
    return annotated;
  });

  return Unsubscriber.Unsubscriber.of({ run, reportPage, annotate });
});

export const layer = Layer.effect(Unsubscriber.Unsubscriber, make).pipe(
  Layer.provide(Layer.merge(layerHttpClient, SecureRandom.layerWebCrypto)),
);
