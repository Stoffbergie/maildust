import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import * as MailStoreWatcher from "./MailStoreWatcher.ts";

export const layer = Layer.effect(
  MailStoreWatcher.MailStoreWatcher,
  FakeMailData.FakeMailData.useSync((data) =>
    MailStoreWatcher.MailStoreWatcher.of({ changes: data.changes }),
  ),
).pipe(Layer.provide(FakeMailData.layer));
