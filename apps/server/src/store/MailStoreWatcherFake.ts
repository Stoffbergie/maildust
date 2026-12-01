import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";

export const layer = Layer.effect(
  MailStoreWatcher.MailStoreWatcher,
  FakeMailData.FakeMailData.useSync((data) =>
    MailStoreWatcher.MailStoreWatcher.of({
      changes: data.changes,
      announce: Effect.fn("MailStoreWatcherFake.announce")(function* (messageKeys) {
        yield* data.modify((state) => [undefined, state, { messageKeys }] as const);
      }),
    }),
  ),
).pipe(Layer.provide(FakeMailData.layer));
