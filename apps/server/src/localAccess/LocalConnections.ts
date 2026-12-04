import type {
  CreatedLocalConnection,
  LocalConnection,
  LocalConnectionNotFoundError,
  LocalConnections as LocalConnectionList,
  LocalConnectionsNotSavedError,
  RevokeLocalConnectionInput,
  UpdateLocalConnectionInput,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/**
 * The connections MCP clients and the CLI use, each with its own token and scope. Only a hash
 * of each token is kept; the token itself is returned once, when the connection is made.
 */
export class LocalConnections extends Context.Service<
  LocalConnections,
  {
    readonly list: Effect.Effect<LocalConnectionList>;
    readonly create: (
      name: string,
    ) => Effect.Effect<CreatedLocalConnection, LocalConnectionsNotSavedError>;
    readonly update: (
      input: UpdateLocalConnectionInput,
    ) => Effect.Effect<
      LocalConnection,
      LocalConnectionNotFoundError | LocalConnectionsNotSavedError
    >;
    readonly revoke: (
      input: RevokeLocalConnectionInput,
    ) => Effect.Effect<LocalConnectionList, LocalConnectionsNotSavedError>;
    /** The connection a token belongs to now, or undefined for a wrong or revoked token. */
    readonly authenticate: (token: string) => Effect.Effect<LocalConnection | undefined>;
  }
>()("@maildust/server/localAccess/LocalConnections") {}
