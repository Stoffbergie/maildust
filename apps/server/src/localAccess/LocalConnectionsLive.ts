// @effect-diagnostics nodeBuiltinImport:off -- Tokens come from Node's CSPRNG, kept as SHA-256 hashes, and stat detects external CLI init updates.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ActionGroup,
  LocalSendReach,
  LocalConnection,
  LocalConnectionNotFoundError,
  LocalConnectionsNotSavedError,
  type AccountId,
  type LocalConnectionId,
} from "@maildust/contracts";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as MailStore from "../store/MailStore.ts";
import { LocalConnections } from "./LocalConnections.ts";

const REAL_FILE_NAME = "local-connections.json";
const SAMPLE_FILE_NAME = "local-connections-sample.json";
const OWNER_ONLY = 0o600;
const TOKEN_PREFIX = "mdc_";

/**
 * Groups and reach are kept as plain names, so a file naming one this build does not know still
 * loads; a connection saved before reach existed sends only to known people. `allAccounts` lets
 * `maildust init` grant every current account in standalone headless mode without needing Full
 * Disk Access in the terminal; any account edit in the desktop UI replaces it with explicit ids.
 */
const StoredConnection = Schema.Struct({
  ...LocalConnection.fields,
  groups: Schema.Array(Schema.String),
  sendTo: Schema.optionalKey(Schema.String),
  allAccounts: Schema.optionalKey(Schema.Boolean),
  tokenHash: Schema.String,
});
type StoredConnection = typeof StoredConnection.Type;

const ConnectionsJson = Schema.fromJsonString(
  Schema.Struct({ connections: Schema.Array(StoredConnection) }),
);
const decodeConnections = Schema.decodeUnknownEffect(ConnectionsJson);
const encodeConnections = Schema.encodeEffect(ConnectionsJson);

function hashToken(token: string): string {
  return NodeCrypto.createHash("sha256").update(token).digest("hex");
}

function sameHash(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "hex");
  const rightBytes = Buffer.from(right, "hex");
  if (leftBytes.length !== rightBytes.length) return false;
  return NodeCrypto.timingSafeEqual(leftBytes, rightBytes);
}

const isActionGroup = Schema.is(ActionGroup);
const isSendReach = Schema.is(LocalSendReach);

function publicConnection(
  stored: StoredConnection,
  allAccountIds: ReadonlyArray<AccountId> | null,
): LocalConnection {
  return {
    id: stored.id,
    name: stored.name,
    accountIds:
      stored.allAccounts === true && allAccountIds !== null ? allAccountIds : stored.accountIds,
    groups: stored.groups.filter(isActionGroup),
    sendTo: isSendReach(stored.sendTo) ? stored.sendTo : "known",
    createdAt: stored.createdAt,
  };
}

function readFileStamp(path: string): string | null {
  try {
    const stat = NodeFS.statSync(path);
    return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const store = yield* MailStore.MailStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const readFromDisk = fileSystem.readFileString(path).pipe(
    Effect.flatMap((text) => decodeConnections(text)),
    Effect.map((file) => file.connections),
    Effect.orElseSucceed((): ReadonlyArray<StoredConnection> => []),
  );

  const initialStamp = readFileStamp(path);
  const loaded = initialStamp === null ? [] : yield* readFromDisk;
  const connections = yield* Ref.make<ReadonlyArray<StoredConnection>>(loaded);
  const loadedStamp = yield* Ref.make<string | null>(initialStamp);
  const writes = yield* Semaphore.make(1);

  /** Reloads from disk whenever an external tool (`maildust init`) atomically replaced the file. */
  const syncFromDisk = Effect.gen(function* () {
    const diskStamp = readFileStamp(path);
    const knownStamp = yield* Ref.get(loadedStamp);
    if (diskStamp === knownStamp) return yield* Ref.get(connections);
    if (diskStamp === null) {
      yield* Ref.set(connections, []);
      yield* Ref.set(loadedStamp, null);
      return [] as ReadonlyArray<StoredConnection>;
    }
    const fresh = yield* fileSystem.readFileString(path).pipe(
      Effect.flatMap((text) => decodeConnections(text)),
      Effect.map((file) => file.connections),
      Effect.option,
    );
    if (fresh._tag === "None") return yield* Ref.get(connections);
    yield* Ref.set(connections, fresh.value);
    yield* Ref.set(loadedStamp, diskStamp);
    return fresh.value;
  });

  const liveAccountIds = store.listAccounts.pipe(
    Effect.map((accounts): ReadonlyArray<AccountId> => accounts.map((account) => account.id)),
    Effect.orElseSucceed((): ReadonlyArray<AccountId> => []),
  );

  const resolvePublic = Effect.fn("LocalConnections.resolvePublic")(function* (
    stored: StoredConnection,
  ) {
    if (stored.allAccounts !== true) return publicConnection(stored, null);
    return publicConnection(stored, yield* liveAccountIds);
  });

  const listOf = Effect.fn("LocalConnections.listOf")(function* (
    stored: ReadonlyArray<StoredConnection>,
  ) {
    const needsAllAccounts = stored.some((entry) => entry.allAccounts === true);
    const allAccountIds = needsAllAccounts ? yield* liveAccountIds : null;
    return {
      connections: stored.map((entry) => publicConnection(entry, allAccountIds)),
    };
  });

  const save = Effect.fn("LocalConnections.save")(
    function* (next: ReadonlyArray<StoredConnection>) {
      const text = yield* encodeConnections({ connections: next });
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text, { mode: OWNER_ONLY });
      yield* fileSystem.chmod(temporary, OWNER_ONLY);
      yield* fileSystem.rename(temporary, path);
    },
    Effect.catch(() =>
      Effect.logWarning("The connections could not be saved.").pipe(
        Effect.andThen(Effect.fail(new LocalConnectionsNotSavedError())),
      ),
    ),
  );

  const commit = (next: ReadonlyArray<StoredConnection>) =>
    save(next).pipe(
      Effect.andThen(Ref.set(connections, next)),
      Effect.andThen(Ref.set(loadedStamp, readFileStamp(path))),
      Effect.uninterruptible,
    );

  const create = Effect.fn("LocalConnections.create")(function* (name: string) {
    const token = `${TOKEN_PREFIX}${NodeCrypto.randomBytes(32).toString("base64url")}`;
    const stored: StoredConnection = {
      id: NodeCrypto.randomUUID() as LocalConnectionId,
      name,
      accountIds: [],
      groups: ["read"],
      sendTo: "known",
      createdAt: DateTime.formatIso(yield* DateTime.now),
      tokenHash: hashToken(token),
    };
    yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* syncFromDisk;
        yield* commit([...current, stored]);
      }),
    );
    return { connection: publicConnection(stored, null), token };
  });

  const update = Effect.fn("LocalConnections.update")(function* (
    input: Parameters<(typeof LocalConnections.Service)["update"]>[0],
  ) {
    const updated = yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* syncFromDisk;
        const existing = current.find((connection) => connection.id === input.id);
        if (existing === undefined) return yield* new LocalConnectionNotFoundError();
        let changed: StoredConnection = {
          ...existing,
          name: input.name ?? existing.name,
          accountIds:
            input.accountIds === undefined ? existing.accountIds : [...new Set(input.accountIds)],
          groups:
            input.groups === undefined
              ? existing.groups
              : [
                  ...new Set(input.groups),
                  ...existing.groups.filter((group) => !isActionGroup(group)),
                ],
        };
        if (input.accountIds !== undefined && changed.allAccounts !== undefined) {
          const { allAccounts: _cleared, ...withoutAll } = changed;
          changed = withoutAll;
        }
        if (input.sendTo !== undefined) changed = { ...changed, sendTo: input.sendTo };
        yield* commit(
          current.map((connection) => (connection.id === input.id ? changed : connection)),
        );
        return changed;
      }),
    );
    return yield* resolvePublic(updated);
  });

  const revoke = Effect.fn("LocalConnections.revoke")(function* (
    input: Parameters<(typeof LocalConnections.Service)["revoke"]>[0],
  ) {
    const remaining = yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* syncFromDisk;
        const next = current.filter((connection) => connection.id !== input.id);
        if (next.length !== current.length) yield* commit(next);
        return next;
      }),
    );
    return yield* listOf(remaining);
  });

  const authenticate = Effect.fn("LocalConnections.authenticate")(function* (token: string) {
    if (!token.startsWith(TOKEN_PREFIX)) return undefined;
    const current = yield* syncFromDisk;
    const presented = hashToken(token);
    const found = current.find((connection) => sameHash(connection.tokenHash, presented));
    if (found === undefined) return undefined;
    return yield* resolvePublic(found);
  });

  return LocalConnections.of({
    list: Effect.flatMap(syncFromDisk, listOf),
    create,
    update,
    revoke,
    authenticate,
  });
});

/** Connections kept in Maildust's application support folder, readable by the owner only. */
export const layer = Layer.effect(LocalConnections, make).pipe(Layer.provide(NodeServices.layer));
