import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { AccountId, IsoDateTime, NonEmptyString } from "./baseSchemas.ts";

/**
 * What a connection may do. `read` lists and reads mail, `organise` changes it without sending,
 * and `send` sends. Nothing outside `send` can cause a message to go out. Each operation names
 * its group in `localOperations.ts`; a new group is added here and there.
 */
export const ActionGroup = Schema.Literals(["read", "organise", "send"]);
export type ActionGroup = typeof ActionGroup.Type;

export const LocalConnectionId = NonEmptyString.pipe(Schema.brand("LocalConnectionId"));
export type LocalConnectionId = typeof LocalConnectionId.Type;

/** One MCP client or CLI profile, limited to these accounts and action groups. */
export const LocalConnection = Schema.Struct({
  id: LocalConnectionId,
  name: Schema.String,
  accountIds: Schema.Array(AccountId),
  groups: Schema.Array(ActionGroup),
  createdAt: IsoDateTime,
});
export type LocalConnection = typeof LocalConnection.Type;

export const LocalConnections = Schema.Struct({
  connections: Schema.Array(LocalConnection),
});
export type LocalConnections = typeof LocalConnections.Type;

export const CreateLocalConnectionInput = Schema.Struct({
  name: NonEmptyString,
});
export type CreateLocalConnectionInput = typeof CreateLocalConnectionInput.Type;

/** The new connection and its token. The token is shown here once and never again. */
export const CreatedLocalConnection = Schema.Struct({
  connection: LocalConnection,
  token: Schema.String,
});
export type CreatedLocalConnection = typeof CreatedLocalConnection.Type;

export const UpdateLocalConnectionInput = Schema.Struct({
  id: LocalConnectionId,
  name: Schema.optionalKey(NonEmptyString),
  accountIds: Schema.optionalKey(Schema.Array(AccountId)),
  groups: Schema.optionalKey(Schema.Array(ActionGroup)),
});
export type UpdateLocalConnectionInput = typeof UpdateLocalConnectionInput.Type;

export const RevokeLocalConnectionInput = Schema.Struct({
  id: LocalConnectionId,
});
export type RevokeLocalConnectionInput = typeof RevokeLocalConnectionInput.Type;

export class LocalConnectionNotFoundError extends Schema.TaggedError<LocalConnectionNotFoundError>()(
  "LocalConnectionNotFoundError",
  {},
) {
  override get message(): string {
    return "That connection no longer exists.";
  }
}

export class LocalConnectionsNotSavedError extends Schema.TaggedError<LocalConnectionsNotSavedError>()(
  "LocalConnectionsNotSavedError",
  {},
) {
  override get message(): string {
    return "The connections could not be saved, so nothing changed.";
  }
}

/** The path on the app's local server that MCP clients and the CLI call. */
export const LOCAL_ACCESS_PATH = "/local/rpc";

/** Where the running app's local server listens. Holds no token. */
export const LocalEndpoint = Schema.Struct({
  url: Schema.String,
});
export type LocalEndpoint = typeof LocalEndpoint.Type;

/**
 * What went wrong, as a stable code. `notRunning` is the client's own: the app could not be
 * reached. A `notFound` item may also be one in an account the connection may not use; the two
 * are never told apart.
 */
export const LocalErrorCode = Schema.Literals([
  "notRunning",
  "unauthorized",
  "notPermitted",
  "notFound",
  "invalid",
  "unavailable",
  "failed",
]);
export type LocalErrorCode = typeof LocalErrorCode.Type;

/** One sentence on what happened and one on what to do next. */
export class LocalAccessError extends Schema.TaggedError<LocalAccessError>()("LocalAccessError", {
  code: LocalErrorCode,
  detail: Schema.String,
  next: Schema.String,
}) {
  override get message(): string {
    return `${this.detail} ${this.next}`;
  }
}

/** The connection a local call was made with, read again on every call. */
export class LocalCaller extends Context.Service<LocalCaller, LocalConnection>()(
  "@maildust/contracts/localAccess/LocalCaller",
) {}

/** Authenticates each local call by its bearer token, checks its group and provides its connection. */
export class LocalCallerAuth extends RpcMiddleware.Service<
  LocalCallerAuth,
  { provides: LocalCaller }
>()("@maildust/contracts/localAccess/LocalCallerAuth", { error: LocalAccessError }) {}

/**
 * What each local operation is, for the server's scope check, the CLI and the MCP tools alike:
 * the group it needs, what it is for, and whether it changes mail.
 */
export class LocalOperation extends Context.Service<
  LocalOperation,
  {
    readonly group: ActionGroup;
    readonly description: string;
    readonly readOnly: boolean;
    readonly destructive: boolean;
    readonly idempotent: boolean;
  }
>()("@maildust/contracts/localAccess/LocalOperation") {}
