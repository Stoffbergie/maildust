import { type ConversationOrder, MAIL_METHODS, type MailChange } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import * as MailClient from "../rpc/client";
import { mailRuntime } from "../rpc/runtime";
import { refreshListsForChange } from "./lists";
import { accounts, mailboxes } from "./mailData";
import { applyPendingToMailboxes, pendingActionsAtom } from "./pending";
import { refreshReaderForChange } from "./reader";
import { refreshCountsWhenSettled } from "./snoozeOverrides";

const RESUBSCRIBE = Schedule.spaced("1 second");

export const engineStatusAtom = mailRuntime
  .atom(
    Stream.unwrap(
      MailClient.MailClient.useSync((client) => client[MAIL_METHODS.engineSubscribeStatus]({})),
    ).pipe(Stream.retry(RESUBSCRIBE)),
  )
  .pipe(Atom.keepAlive);

/** How Mail orders a conversation, from Mail's own setting: newest first until the engine says. */
export const conversationOrderAtom = Atom.make((get): ConversationOrder => {
  const status = get(engineStatusAtom);
  return status._tag === "Success" ? status.value.conversationOrder : "newestFirst";
});

/** Mailboxes with the unread counts of actions still on their way to Mail already applied. */
export const visibleMailboxesAtom = Atom.make((get) => {
  const loaded = get(mailboxes.atom);
  if (loaded.value === null) return loaded;
  const pending = get(pendingActionsAtom);
  return {
    ...loaded,
    value: applyPendingToMailboxes(loaded.value, pending, loaded.requestedAt),
  };
});

function handleChange(change: MailChange, isFirstSync: boolean) {
  if (change._tag === "synced" && isFirstSync) return;
  const changed = change._tag === "changed" ? change : null;
  void mailboxes.refresh();
  refreshCountsWhenSettled();
  if (changed === null || changed.accountsChanged) void accounts.refresh();
  refreshListsForChange(changed);
  refreshReaderForChange(changed);
}

/**
 * Follows the server's change stream and refreshes what is on screen. A `synced` after the first
 * one means the socket came back, and anything may have changed while it was gone. The shell keeps
 * this mounted for the life of the window.
 */
export const mailChangesAtom = mailRuntime
  .atom(() => {
    let synced = false;
    return Stream.unwrap(
      MailClient.MailClient.useSync((client) => client[MAIL_METHODS.changesSubscribe]({})),
    ).pipe(
      Stream.tap((change) =>
        Effect.sync(() => {
          handleChange(change, !synced);
          if (change._tag === "synced") synced = true;
        }),
      ),
      Stream.retry(RESUBSCRIBE),
    );
  })
  .pipe(Atom.keepAlive);
