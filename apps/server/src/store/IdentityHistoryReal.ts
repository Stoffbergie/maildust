import {
  MAX_PEOPLE_RESULTS,
  type AccountId,
  type GreetingInput,
  type IdentityHistoryInput,
  type PeopleSearchInput,
  type UsuallyIncludedInput,
} from "@mailbridge/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as IdentityHistory from "../identity/IdentityHistory.ts";
import {
  addChangedMessages,
  buildCorrespondenceIndex,
  historyOf,
  nameOf,
  peopleOf,
  type CorrespondenceIndex,
} from "./correspondence.ts";
import { greetingFor, searchPeople, usualCompanions } from "./correspondencePeople.ts";
import { readCatalog } from "./mailboxCatalog.ts";
import * as MailStore from "./MailStore.ts";
import * as MailStoreDatabase from "./MailStoreDatabase.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";

/** Removed messages leave counts a little high until the next rebuild, at most this often. */
const REBUILD_AFTER_REMOVALS = Duration.minutes(5);
const DEFAULT_PEOPLE_RESULTS = 8;

function normalised(addresses: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(addresses.map((address) => address.trim().toLowerCase()))];
}

const make = Effect.gen(function* () {
  const database = yield* MailStoreDatabase.MailStoreDatabase;
  const store = yield* MailStore.MailStore;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const guard = yield* Semaphore.make(1);
  let index: CorrespondenceIndex | null = null;
  let stale = false;
  let builtAtMillis = 0;

  const accountAddresses = store.listAccounts.pipe(
    Effect.map(
      (accounts) =>
        new Map<AccountId, ReadonlyArray<string>>(
          accounts
            .filter((account) => account.kind !== "local")
            .map((account) => [account.id, account.identities.map((identity) => identity.address)]),
        ),
    ),
  );

  const rebuild = Effect.gen(function* () {
    const addresses = yield* accountAddresses;
    const startedAt = yield* Clock.currentTimeMillis;
    const built = yield* database.use((open) =>
      buildCorrespondenceIndex(open, readCatalog(open), addresses),
    );
    index = built;
    stale = false;
    builtAtMillis = yield* Clock.currentTimeMillis;
    yield* Effect.logDebug("Built the correspondence index", {
      correspondents: built.correspondents.size,
      millis: builtAtMillis - startedAt,
    });
    return built;
  });

  const current = guard.withPermits(1)(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const due = stale && now - builtAtMillis >= Duration.toMillis(REBUILD_AFTER_REMOVALS);
      if (index !== null && !due) return index;
      return yield* rebuild;
    }),
  );

  const followChanges = watcher.changes.pipe(
    Stream.runForEach((change) =>
      guard.withPermits(1)(
        Effect.gen(function* () {
          if (index === null) return;
          if (change._tag === "resync") {
            stale = true;
            builtAtMillis = 0;
            return;
          }
          if (change._tag !== "changed") return;
          if (change.accountsChanged) {
            stale = true;
            builtAtMillis = 0;
          }
          if (change.removedMessageIds.length > 0) stale = true;
          const known = index;
          const rowIds = change.messageIds.map(Number).filter(Number.isInteger);
          yield* database.use((open) => addChangedMessages(open, known, rowIds));
        }).pipe(Effect.catchTags({ MailStoreUnavailableError: () => Effect.void })),
      ),
    ),
  );
  yield* Effect.forkScoped(followChanges);
  yield* Effect.forkScoped(
    current.pipe(Effect.catchTags({ MailStoreUnavailableError: () => Effect.void })),
  );

  return IdentityHistory.IdentityHistory.of({
    history: Effect.fn("IdentityHistoryReal.history")(function* (input: IdentityHistoryInput) {
      const built = yield* current;
      const asked = [...new Set(input.addresses.map((address) => address.trim().toLowerCase()))];
      return { correspondents: asked.map((address) => historyOf(built, address)) };
    }),
    searchPeople: Effect.fn("IdentityHistoryReal.searchPeople")(function* (
      input: PeopleSearchInput,
    ) {
      const built = yield* current;
      const nowSeconds = (yield* Clock.currentTimeMillis) / 1000;
      const limit = Math.min(input.limit ?? DEFAULT_PEOPLE_RESULTS, MAX_PEOPLE_RESULTS);
      return { people: searchPeople(peopleOf(built), input.query, nowSeconds, limit) };
    }),
    usuallyIncluded: Effect.fn("IdentityHistoryReal.usuallyIncluded")(function* (
      input: UsuallyIncludedInput,
    ) {
      const built = yield* current;
      const recipients = normalised(input.recipients);
      const exclude = new Set([...recipients, ...built.own.keys()]);
      const limit = Math.min(input.limit ?? DEFAULT_PEOPLE_RESULTS, MAX_PEOPLE_RESULTS);
      const people = usualCompanions(
        built.people,
        recipients,
        exclude,
        (address) => nameOf(built, address),
        limit,
      );
      return { people };
    }),
    greeting: Effect.fn("IdentityHistoryReal.greeting")(function* (input: GreetingInput) {
      const built = yield* current;
      const to = input.to.map((recipient) => ({
        address: recipient.address.trim().toLowerCase(),
        name: recipient.name,
      }));
      return { greeting: greetingFor(built.people, to) };
    }),
  });
});

/** Answers from an in-memory index of every exchange, kept current from the change watcher. */
export const layer = Layer.effect(IdentityHistory.IdentityHistory, make);
