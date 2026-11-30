import { MAIL_METHODS } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import { DesktopMailClient } from "./DesktopMailClient.ts";

const RESUBSCRIBE_DELAY = "2 seconds";

function showCount(count: number): void {
  Electron.app.dock?.setBadge(count > 0 ? String(count) : "");
}

/**
 * Keeps the Dock icon badged with the number of unread conversations in the unified inbox, across
 * every account, with no badge at zero. The server counts again after every change in the store,
 * over the app's own connection, so the badge stays right with the window closed. A count the
 * server cannot read clears the badge; a lost subscription is opened again.
 */
export const keepInboxBadge = Effect.gen(function* () {
  const client = yield* DesktopMailClient;
  const readCount = client[MAIL_METHODS.messagesInboxUnread]({}).pipe(
    Effect.map((count) => count.conversations),
    Effect.orElseSucceed(() => 0),
  );
  const followChanges = client[MAIL_METHODS.changesSubscribe]({}).pipe(
    Stream.mapEffect(() => readCount),
    Stream.changes,
    Stream.runForEach((count) => Effect.sync(() => showCount(count))),
  );
  return yield* followChanges.pipe(
    Effect.catch((error) => Effect.logWarning("The Dock badge lost its subscription.", error)),
    Effect.andThen(Effect.sleep(RESUBSCRIBE_DELAY)),
    Effect.forever,
  );
}).pipe(Effect.ensuring(Effect.sync(() => showCount(0))), Effect.withSpan("desktop.inboxBadge"));
