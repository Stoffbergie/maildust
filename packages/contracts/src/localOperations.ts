import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AccountId, EmailAddress, IsoDateTime } from "./baseSchemas.ts";
import { ActionGroup, LocalAccessError, LocalCallerAuth, LocalOperation } from "./localAccess.ts";
import { AccountKind } from "./mail.ts";

/**
 * One operation MCP clients and the CLI can call, under the same name in both. Its group is
 * what the server checks on every call.
 */
function operation<
  const Name extends string,
  Payload extends Schema.Struct<Schema.Struct.Fields>,
  Success extends Schema.Top,
>(
  name: Name,
  options: {
    readonly group: ActionGroup;
    readonly description: string;
    readonly readOnly: boolean;
    readonly destructive: boolean;
    readonly idempotent: boolean;
    readonly payload: Payload;
    readonly success: Success;
  },
) {
  return Rpc.make(name, {
    payload: options.payload,
    success: options.success,
    error: LocalAccessError,
  }).annotate(LocalOperation, {
    group: options.group,
    description: options.description,
    readOnly: options.readOnly,
    destructive: options.destructive,
    idempotent: options.idempotent,
  });
}

export const LocalOverview = Schema.Struct({
  connection: Schema.Struct({ name: Schema.String, groups: Schema.Array(ActionGroup) }),
  accounts: Schema.Array(
    Schema.Struct({
      id: AccountId,
      name: Schema.String,
      kind: AccountKind,
      addresses: Schema.Array(EmailAddress),
    }),
  ),
  /** Now, with the owner's offset. */
  now: IsoDateTime,
  timeZone: Schema.String,
});
export type LocalOverview = typeof LocalOverview.Type;

export const OverviewOperation = operation("overview", {
  group: "read",
  description:
    "Start here. What this connection may do and the accounts it may use with their sending addresses, and the current time and time zone.",
  readOnly: true,
  destructive: false,
  idempotent: true,
  payload: Schema.Struct({}),
  success: LocalOverview,
});

/** Every operation, each limited to its connection's accounts and groups. */
export const LocalRpcGroup = RpcGroup.make(OverviewOperation).middleware(LocalCallerAuth);
