import type {
  AccountId,
  CorrespondentHistory,
  IdentityHistoryInput,
  IdentityUsage,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import type { FakeMailState } from "../fake/fakeSeed.ts";
import * as IdentityHistory from "../identity/IdentityHistory.ts";

interface Usage {
  sentCount: number;
  lastSent: string | null;
  receivedCount: number;
  lastReceived: string | null;
}

function later(current: string | null, next: string): string {
  return current === null || next > current ? next : current;
}

function historyIn(state: FakeMailState, person: string): CorrespondentHistory {
  const own = new Map<string, AccountId>();
  for (const account of state.accounts) {
    for (const address of account.addresses) own.set(address.toLowerCase(), account.id);
  }
  const usages = new Map<string, Usage>();
  const names = new Map<string, number>();
  const usageFor = (identity: string) => {
    const existing = usages.get(identity);
    if (existing !== undefined) return existing;
    const created: Usage = { sentCount: 0, lastSent: null, receivedCount: 0, lastReceived: null };
    usages.set(identity, created);
    return created;
  };
  for (const message of state.messages.values()) {
    const from = message.summary.from.address.toLowerCase();
    const recipients = [...message.to, ...message.cc];
    if (own.has(from)) {
      const toPerson = recipients.find((recipient) => recipient.address.toLowerCase() === person);
      if (toPerson === undefined) continue;
      const usage = usageFor(from);
      usage.sentCount += 1;
      usage.lastSent = later(usage.lastSent, message.sentAt);
      if (toPerson.name !== null) names.set(toPerson.name, (names.get(toPerson.name) ?? 0) + 1);
      continue;
    }
    if (from !== person) continue;
    const senderName = message.summary.from.name;
    if (senderName !== null) names.set(senderName, (names.get(senderName) ?? 0) + 1);
    for (const recipient of recipients) {
      const identity = recipient.address.toLowerCase();
      if (!own.has(identity)) continue;
      const usage = usageFor(identity);
      usage.receivedCount += 1;
      usage.lastReceived = later(usage.lastReceived, message.summary.receivedAt);
    }
  }
  const identities: Array<IdentityUsage> = [...usages].map(([address, usage]) => ({
    address,
    accountId: own.get(address) ?? null,
    sentCount: usage.sentCount,
    lastSentAt: usage.lastSent,
    receivedCount: usage.receivedCount,
    lastReceivedAt: usage.lastReceived,
  }));
  identities.sort(
    (left, right) =>
      right.sentCount * 2 + right.receivedCount - (left.sentCount * 2 + left.receivedCount),
  );
  return {
    address: person,
    names: [...names].toSorted((left, right) => right[1] - left[1]).map(([name]) => name),
    identities,
  };
}

const make = Effect.gen(function* () {
  const data = yield* FakeMailData.FakeMailData;
  return IdentityHistory.IdentityHistory.of({
    history: Effect.fn("IdentityHistoryFake.history")(function* (input: IdentityHistoryInput) {
      const state = yield* data.read;
      const asked = [...new Set(input.addresses.map((address) => address.trim().toLowerCase()))];
      return { correspondents: asked.map((address) => historyIn(state, address)) };
    }),
  });
});

export const layer = Layer.effect(IdentityHistory.IdentityHistory, make).pipe(
  Layer.provide(FakeMailData.layer),
);
