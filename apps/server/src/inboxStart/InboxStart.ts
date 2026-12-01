import type { InboxStartNotSavedError, IsoDateTime } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface InboxStartState {
  /** Null shows everything the server's inboxes hold. */
  readonly startsAt: IsoDateTime | null;
  /** Whether the owner has answered the day-one question. */
  readonly decided: boolean;
}

/**
 * Where Mailbridge's inbox starts: mail older than this is treated as settled in Mailbridge while
 * it stays in the inbox on the server. Kept on disk next to the snooze book.
 */
export class InboxStart extends Context.Service<
  InboxStart,
  {
    readonly state: Effect.Effect<InboxStartState>;
    /** Saves where the inbox starts, then applies it; nothing changes when saving fails. */
    readonly set: (startsAt: IsoDateTime | null) => Effect.Effect<void, InboxStartNotSavedError>;
  }
>()("@mailbridge/server/inboxStart/InboxStart") {}
