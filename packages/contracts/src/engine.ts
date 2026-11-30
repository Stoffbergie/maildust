import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";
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

/**
 * Whether macOS lets Mailbridge control Mail. `notDetermined` means macOS will ask the first time
 * Mailbridge acts; `unknown` means it could not be checked, for example while Mail is not running.
 */
export const AutomationAccess = Schema.Literals(["allowed", "denied", "notDetermined", "unknown"]);
export type AutomationAccess = typeof AutomationAccess.Type;

/** Progress of the body-search index. Search returns partial results while it builds. */
export const SearchIndexStatus = Schema.Struct({
  state: Schema.Literals(["building", "ready", "unavailable"]),
  indexed: NonNegativeInt,
  total: NonNegativeInt,
});
export type SearchIndexStatus = typeof SearchIndexStatus.Type;

/** `readOnly` never sends anything to Mail: every action and send fails with a typed error. */
export const EngineMode = Schema.Literals(["live", "readOnly"]);
export type EngineMode = typeof EngineMode.Type;

export const EngineStatus = Schema.Struct({
  mode: EngineMode,
  store: StoreAccess,
  mail: MailAppState,
  automation: AutomationAccess,
  searchIndex: SearchIndexStatus,
  checkedAt: IsoDateTime,
});
export type EngineStatus = typeof EngineStatus.Type;
