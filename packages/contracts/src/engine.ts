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
  /** Running as a normal app with its Dock icon; false while Mail runs quietly or is not running. */
  normalApp: Schema.Boolean,
});
export type MailAppState = typeof MailAppState.Type;

/**
 * Whether macOS lets Maildust control Mail. `notDetermined` means macOS will ask the first time
 * Maildust acts; `unknown` means it could not be checked, for example while Mail is not running.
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

/**
 * How Mail orders the messages of a conversation, from its own setting: the newest at the top, or
 * the oldest. Maildust shows a conversation the same way.
 */
export const ConversationOrder = Schema.Literals(["newestFirst", "oldestFirst"]);
export type ConversationOrder = typeof ConversationOrder.Type;

export const MailMemoryReclaimAction = Schema.Literals(["skipped", "closedViewers", "restarted"]);
export type MailMemoryReclaimAction = typeof MailMemoryReclaimAction.Type;

export const MailMemoryReclaimResult = Schema.Struct({
  action: MailMemoryReclaimAction,
  beforeBytes: Schema.NullOr(NonNegativeInt),
  afterBytes: Schema.NullOr(NonNegativeInt),
});
export type MailMemoryReclaimResult = typeof MailMemoryReclaimResult.Type;

export const EngineStatus = Schema.Struct({
  mode: EngineMode,
  store: StoreAccess,
  mail: MailAppState,
  automation: AutomationAccess,
  searchIndex: SearchIndexStatus,
  conversationOrder: ConversationOrder,
  checkedAt: IsoDateTime,
});
export type EngineStatus = typeof EngineStatus.Type;
