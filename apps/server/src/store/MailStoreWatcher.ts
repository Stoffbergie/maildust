import type { MailChange } from "@mailbridge/contracts";
import * as Context from "effect/Context";
import type * as Stream from "effect/Stream";

/** Notices changes to Apple Mail's store and reports what changed. */
export class MailStoreWatcher extends Context.Service<
  MailStoreWatcher,
  {
    /** Each run starts with `synced` at the current sequence, then follows every change. */
    readonly changes: Stream.Stream<MailChange>;
  }
>()("@mailbridge/server/store/MailStoreWatcher") {}
