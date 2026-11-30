import * as Schema from "effect/Schema";

import { IsoDateTime } from "./baseSchemas.ts";
import { MailStoreUnavailableReason } from "./errors.ts";

export const StoreAccess = Schema.TaggedUnion({
  readable: {},
  unavailable: { reason: MailStoreUnavailableReason },
});
export type StoreAccess = typeof StoreAccess.Type;

export const MailAppState = Schema.Struct({
  running: Schema.Boolean,
  /** Mail only syncs while it runs; with Mail quit the store is readable but goes stale. */
  syncing: Schema.Boolean,
});
export type MailAppState = typeof MailAppState.Type;

export const EngineStatus = Schema.Struct({
  store: StoreAccess,
  mail: MailAppState,
  checkedAt: IsoDateTime,
});
export type EngineStatus = typeof EngineStatus.Type;
