import type { MessageRef } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { withDeadline } from "../deadlines/deadlines.ts";
import { withOwnInvitees } from "../invites/calendarInvite.ts";
import { withParcels } from "../parcels/parcelNumbers.ts";
import { withQuickActions } from "../quickActions/quickActions.ts";
import * as MailStore from "../store/MailStore.ts";
import * as Unsubscriber from "../unsubscribe/Unsubscriber.ts";

/**
 * Reads a message with what Maildust found in it: a way to unsubscribe, an invite, a code or
 * main button, parcel tracking and a deadline. The app's reader and local connections share it.
 */
export const makeDetailWithInsights = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const unsubscriber = yield* Unsubscriber.Unsubscriber;
  return (message: MessageRef) =>
    store.getMessageDetail(message).pipe(
      Effect.flatMap(unsubscriber.annotate),
      Effect.filterOrElse(
        (detail) => detail.invite === undefined,
        (detail) => Effect.map(store.listAccounts, (accounts) => withOwnInvitees(detail, accounts)),
      ),
      Effect.map(withQuickActions),
      Effect.map(withParcels),
      Effect.flatMap((detail) =>
        Effect.map(Clock.currentTimeMillis, (now) => withDeadline(detail, now)),
      ),
    );
});
