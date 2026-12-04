import {
  MAX_PEOPLE_RESULTS,
  type AccountId,
  type CorrespondentHistory,
  type GreetingInput,
  type IdentityHistoryInput,
  type IdentityUsage,
  type PeopleSearchInput,
  type UsuallyIncludedInput,
} from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import type { FakeMailState } from "../fake/fakeSeed.ts";
import * as IdentityHistory from "../identity/IdentityHistory.ts";
import {
  foldCompanions,
  foldGreetings,
  greetingFor,
  makePeopleIndex,
  searchPeople,
  usualCompanions,
  type ParticipantRow,
  type PersonSummary,
} from "./correspondencePeople.ts";

const DEFAULT_PEOPLE_RESULTS = 8;
const RECIPIENT_TO = 0;
const RECIPIENT_CC = 1;

function ownAddressesOf(state: FakeMailState): Map<string, AccountId> {
  const own = new Map<string, AccountId>();
  for (const account of state.accounts) {
    for (const identity of account.identities) own.set(identity.address.toLowerCase(), account.id);
  }
  return own;
}

function secondsOf(iso: string | null): number {
  if (iso === null) return 0;
  const millis = Date.parse(iso);
  return Number.isNaN(millis) ? 0 : millis / 1000;
}

/** The fake mailbox folded the way the real index folds the store, through the same functions. */
function peopleIndexIn(state: FakeMailState) {
  const own = ownAddressesOf(state);
  const rowIds = new Map<string, number>();
  const addresses = new Map<number, { readonly address: string; readonly name: string }>();
  const rowOf = (address: string, name: string | null) => {
    const lower = address.toLowerCase();
    const known = rowIds.get(lower);
    if (known !== undefined) return known;
    const rowId = rowIds.size + 1;
    rowIds.set(lower, rowId);
    addresses.set(rowId, { address: lower, name: name ?? "" });
    return rowId;
  };
  const rows: Array<ParticipantRow> = [];
  const openings = new Map<number, string>();
  let globalId = 0;
  for (const message of state.messages.values()) {
    globalId += 1;
    const sender = rowOf(message.summary.from.address, message.summary.from.name);
    const date = secondsOf(message.sentAt);
    for (const recipient of message.to) {
      rows.push([globalId, sender, rowOf(recipient.address, recipient.name), date, RECIPIENT_TO]);
    }
    for (const recipient of message.cc) {
      rows.push([globalId, sender, rowOf(recipient.address, recipient.name), date, RECIPIENT_CC]);
    }
    openings.set(globalId, message.text);
  }
  const known = { own, addresses };
  const namesByAddress = new Map<string, Array<string>>();
  for (const { address, name } of addresses.values()) {
    if (name !== "") namesByAddress.set(address, [name]);
  }
  const people = makePeopleIndex();
  foldCompanions(people, known, rows);
  foldGreetings(people, known, (address) => namesByAddress.get(address) ?? [], rows, openings);
  return { own, people, namesByAddress, addresses: [...rowIds.keys()] };
}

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
    for (const identity of account.identities) own.set(identity.address.toLowerCase(), account.id);
  }
  const drafts = new Set(
    state.mailboxes.filter((mailbox) => mailbox.role === "drafts").map((mailbox) => mailbox.id),
  );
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
      if (drafts.has(message.summary.mailboxId)) continue;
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
    searchPeople: Effect.fn("IdentityHistoryFake.searchPeople")(function* (
      input: PeopleSearchInput,
    ) {
      const state = yield* data.read;
      const { own, addresses } = peopleIndexIn(state);
      const summaries: Array<PersonSummary> = addresses
        .filter((address) => !own.has(address))
        .map((address) => {
          const history = historyIn(state, address);
          const sum = (pick: (usage: IdentityUsage) => number) =>
            history.identities.reduce((total, usage) => total + pick(usage), 0);
          const latest = (pick: (usage: IdentityUsage) => string | null) =>
            Math.max(0, ...history.identities.map((usage) => secondsOf(pick(usage))));
          return {
            address,
            names: history.names,
            sentCount: sum((usage) => usage.sentCount),
            lastSent: latest((usage) => usage.lastSentAt),
            receivedCount: sum((usage) => usage.receivedCount),
            lastReceived: latest((usage) => usage.lastReceivedAt),
          };
        });
      const nowSeconds = (yield* Clock.currentTimeMillis) / 1000;
      const limit = Math.min(input.limit ?? DEFAULT_PEOPLE_RESULTS, MAX_PEOPLE_RESULTS);
      return { people: searchPeople(summaries, input.query, nowSeconds, limit) };
    }),
    usuallyIncluded: Effect.fn("IdentityHistoryFake.usuallyIncluded")(function* (
      input: UsuallyIncludedInput,
    ) {
      const state = yield* data.read;
      const { own, people, namesByAddress } = peopleIndexIn(state);
      const recipients = [...new Set(input.recipients.map((address) => address.toLowerCase()))];
      const exclude = new Set([...recipients, ...own.keys()]);
      const limit = Math.min(input.limit ?? DEFAULT_PEOPLE_RESULTS, MAX_PEOPLE_RESULTS);
      return {
        people: usualCompanions(
          people,
          recipients,
          exclude,
          (address) => namesByAddress.get(address)?.[0] ?? null,
          limit,
        ),
      };
    }),
    greeting: Effect.fn("IdentityHistoryFake.greeting")(function* (input: GreetingInput) {
      const state = yield* data.read;
      const { people } = peopleIndexIn(state);
      const to = input.to.map((recipient) => ({
        address: recipient.address.toLowerCase(),
        name: recipient.name,
      }));
      return { greeting: greetingFor(people, to) };
    }),
  });
});

export const layer = Layer.effect(IdentityHistory.IdentityHistory, make).pipe(
  Layer.provide(FakeMailData.layer),
);
