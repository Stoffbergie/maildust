import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BlockListNotSavedError,
  BlockRefusedError,
  BlockedSender,
  type BlockedSenders,
} from "@mailbridge/contracts";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MailStore from "../store/MailStore.ts";
import { BlockList } from "./BlockList.ts";

const BLOCK_FILE_NAME = "blocked-senders.json";
const MAX_ADDRESS_LENGTH = 320;

const BlockFile = Schema.Struct({ senders: Schema.Array(BlockedSender) });
const BlockJson = Schema.fromJsonString(BlockFile);
const decodeBlockFile = Schema.decodeUnknownEffect(BlockJson);
const encodeBlockFile = Schema.encodeEffect(BlockJson);

interface Storage {
  readonly load: Effect.Effect<ReadonlyArray<BlockedSender>>;
  readonly save: (
    senders: ReadonlyArray<BlockedSender>,
  ) => Effect.Effect<void, BlockListNotSavedError>;
}

/** An exact address: one @ with something on each side, no spaces, and not absurdly long. */
function isExactAddress(address: string): boolean {
  if (address.length === 0 || address.length > MAX_ADDRESS_LENGTH) return false;
  const at = address.indexOf("@");
  if (at <= 0 || at !== address.lastIndexOf("@") || at === address.length - 1) return false;
  for (const character of address) {
    if (character.trim() === "") return false;
  }
  return true;
}

function listOf(senders: ReadonlyArray<BlockedSender>): BlockedSenders {
  return {
    senders: senders.toSorted((left, right) => right.blockedAt.localeCompare(left.blockedAt)),
  };
}

const makeBlockList = Effect.fn("makeBlockList")(function* (storage: Storage) {
  const store = yield* MailStore.MailStore;
  const senders = yield* Ref.make(yield* storage.load);
  const writes = yield* Semaphore.make(1);

  const ownAddresses = store.listAccounts.pipe(
    Effect.map(
      (accounts) =>
        new Set(
          accounts.flatMap((account) =>
            account.identities.map((identity) => identity.address.toLowerCase()),
          ),
        ),
    ),
  );

  const add = Effect.fn("BlockList.add")(function* (raw: string) {
    const address = raw.trim().toLowerCase();
    if (!isExactAddress(address)) return yield* new BlockRefusedError({ reason: "notAnAddress" });
    if ((yield* ownAddresses).has(address)) {
      return yield* new BlockRefusedError({ reason: "ownAddress" });
    }
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(senders);
        if (current.some((sender) => sender.address === address)) {
          return { ...listOf(current), added: false };
        }
        const blockedAt = DateTime.formatIso(yield* DateTime.now);
        const next = [...current, { address, blockedAt }];
        yield* storage.save(next);
        yield* Ref.set(senders, next);
        return { ...listOf(next), added: true };
      }),
    );
  });

  const remove = Effect.fn("BlockList.remove")(function* (raw: string) {
    const address = raw.trim().toLowerCase();
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(senders);
        const next = current.filter((sender) => sender.address !== address);
        if (next.length === current.length) return listOf(current);
        yield* storage.save(next);
        yield* Ref.set(senders, next);
        return listOf(next);
      }),
    );
  });

  return BlockList.of({
    list: Effect.map(Ref.get(senders), listOf),
    blockedSince: Effect.map(
      Ref.get(senders),
      (current) => new Map(current.map((sender) => [sender.address, Date.parse(sender.blockedAt)])),
    ),
    add,
    remove,
  });
});

/** Keeps the block list in Mailbridge's application support folder, next to its other state. */
export const layerFile = Layer.effect(
  BlockList,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* Config.String("HOME");
    const directory = `${home}/Library/Application Support/Mailbridge`;
    const path = `${directory}/${BLOCK_FILE_NAME}`;
    return yield* makeBlockList({
      load: fileSystem.readFileString(path).pipe(
        Effect.flatMap((text) => decodeBlockFile(text)),
        Effect.map((file) => file.senders),
        Effect.orElseSucceed((): ReadonlyArray<BlockedSender> => []),
      ),
      save: Effect.fn("BlockList.save")(
        function* (senders: ReadonlyArray<BlockedSender>) {
          const text = yield* encodeBlockFile({ senders });
          yield* fileSystem.makeDirectory(directory, { recursive: true });
          const temporary = `${path}.tmp`;
          yield* fileSystem.writeFileString(temporary, text);
          yield* fileSystem.rename(temporary, path);
        },
        Effect.catch((error) =>
          Effect.logWarning("The block list could not be saved.", error).pipe(
            Effect.andThen(Effect.fail(new BlockListNotSavedError())),
          ),
        ),
      ),
    });
  }),
).pipe(Layer.provide(NodeServices.layer));

/** Keeps the block list for the life of the process, for the fake mailbox. */
export const layerMemory = Layer.effect(
  BlockList,
  makeBlockList({ load: Effect.succeed([]), save: () => Effect.void }),
);
