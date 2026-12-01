import type { MailChange, MessageKey } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** Notices changes to Apple Mail's store and reports what changed. */
export class MailStoreWatcher extends Context.Service<
  MailStoreWatcher,
  {
    /** Each run starts with `synced` at the current sequence, then follows every change. */
    readonly changes: Stream.Stream<MailChange>;
    /**
     * Tells every subscriber that Mailbridge's own state changed what lists show, such as a
     * snooze, as a change touching these messages' keys and no rows.
     */
    readonly announce: (messageKeys: ReadonlyArray<MessageKey>) => Effect.Effect<void>;
  }
>()("@mailbridge/server/store/MailStoreWatcher") {}
