// @effect-diagnostics nodeBuiltinImport:off -- Tokens come from Node's CSPRNG and are kept only as SHA-256 hashes.
import * as NodeCrypto from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ActionGroup,
  LocalSendReach,
  LocalConnection,
  LocalConnectionNotFoundError,
  LocalConnectionsNotSavedError,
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
import { LocalConnections } from "./LocalConnections.ts";

const REAL_FILE_NAME = "local-connections.json";
const SAMPLE_FILE_NAME = "local-connections-sample.json";
const OWNER_ONLY = 0o600;
const TOKEN_PREFIX = "mdc_";

/**
 * Groups and reach are kept as plain names, so a file naming one this build does not know still
 * loads; a connection saved before reach existed sends only to known people.
 */
const StoredConnection = Schema.Struct({
  ...LocalConnection.fields,
  groups: Schema.Array(Schema.String),
  sendTo: Schema.optionalKey(Schema.String),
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

function publicConnection(stored: StoredConnection): LocalConnection {
  return {
    id: stored.id,
    name: stored.name,
    accountIds: stored.accountIds,
    groups: stored.groups.filter(isActionGroup),
    sendTo: isSendReach(stored.sendTo) ? stored.sendTo : "known",
    createdAt: stored.createdAt,
  };
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const loaded = yield* fileSystem.readFileString(path).pipe(
    Effect.flatMap((text) => decodeConnections(text)),
    Effect.map((file) => file.connections),
    Effect.orElseSucceed((): ReadonlyArray<StoredConnection> => []),
  );
  const connections = yield* Ref.make(loaded);
  const writes = yield* Semaphore.make(1);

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
    save(next).pipe(Effect.andThen(Ref.set(connections, next)), Effect.uninterruptible);

  const listOf = (stored: ReadonlyArray<StoredConnection>) => ({
    connections: stored.map(publicConnection),
  });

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
        yield* commit([...(yield* Ref.get(connections)), stored]);
      }),
    );
    return { connection: publicConnection(stored), token };
  });

  const update = Effect.fn("LocalConnections.update")(function* (
    input: Parameters<(typeof LocalConnections.Service)["update"]>[0],
  ) {
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(connections);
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
        if (input.sendTo !== undefined) changed = { ...changed, sendTo: input.sendTo };
        yield* commit(
          current.map((connection) => (connection.id === input.id ? changed : connection)),
        );
        return publicConnection(changed);
      }),
    );
  });

  const revoke = Effect.fn("LocalConnections.revoke")(function* (
    input: Parameters<(typeof LocalConnections.Service)["revoke"]>[0],
  ) {
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(connections);
        const next = current.filter((connection) => connection.id !== input.id);
        if (next.length !== current.length) yield* commit(next);
        return listOf(next);
      }),
    );
  });

  const authenticate = (token: string) =>
    Effect.map(Ref.get(connections), (current) => {
      if (!token.startsWith(TOKEN_PREFIX)) return undefined;
      const presented = hashToken(token);
      const found = current.find((connection) => sameHash(connection.tokenHash, presented));
      return found === undefined ? undefined : publicConnection(found);
    });

  return LocalConnections.of({
    list: Effect.map(Ref.get(connections), listOf),
    create,
    update,
    revoke,
    authenticate,
  });
});

/** Connections kept in Maildust's application support folder, readable by the owner only. */
export const layer = Layer.effect(LocalConnections, make).pipe(Layer.provide(NodeServices.layer));
