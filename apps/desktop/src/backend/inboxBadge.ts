import { MAIL_METHODS } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import { DesktopMailClient } from "./DesktopMailClient.ts";

const RECONNECT_INTERVAL = "2 seconds";

function showCount(count: number): void {
  Electron.app.dock?.setBadge(count > 0 ? String(count) : "");
}

/**
 * Keeps the Dock icon badged with the number of unread conversations in the unified inbox, across
 * every account, with no badge at zero. Counted by the server after every change in the store, so
 * it stays right with the window closed. A count the server cannot read clears the badge.
 */
export const keepInboxBadge = Effect.gen(function* () {
  const client = yield* DesktopMailClient;
  const readCount = client[MAIL_METHODS.messagesInboxUnread]({}).pipe(
    Effect.map((count) => count.conversations),
    Effect.catch(() => Effect.succeed(0)),
  );
  yield* client[MAIL_METHODS.changesSubscribe]({}).pipe(
    Stream.mapEffect(() => readCount),
    Stream.changes,
    Stream.runForEach((count) => Effect.sync(() => showCount(count))),
    Effect.retry(Schedule.spaced(RECONNECT_INTERVAL)),
  );
}).pipe(
  Effect.ensuring(Effect.sync(() => showCount(0))),
  Effect.withSpan("desktop.inboxBadge"),
);
