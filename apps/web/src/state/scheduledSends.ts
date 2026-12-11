import { MAIL_METHODS, type ScheduledSend, type SendId } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { mailRuntime, runMail } from "../rpc/runtime";
import { failureOf } from "./loadable";
import { type ListSource, locationOf } from "./scopes";

const RESUBSCRIBE = Schedule.spaced("1 second");

function sortSoonestFirst(items: ReadonlyArray<ScheduledSend>): ReadonlyArray<ScheduledSend> {
  if (items.length <= 1) return items;
  return [...items].toSorted((left, right) => Date.parse(left.sendAt) - Date.parse(right.sendAt));
}

/** Messages scheduled for Send Later on the server, soonest first. */
export const scheduledSendsAtom = Atom.make<ReadonlyArray<ScheduledSend>>([]).pipe(Atom.keepAlive);

/** Count of scheduled sends, added to the sidebar Drafts badge. */
export const scheduledCountAtom = Atom.make((get): number => get(scheduledSendsAtom).length);

/** Subscribes to the server's scheduled sends list so the UI stays current as messages send. */
export const scheduledSendsStreamAtom = mailRuntime.atom(() =>
  Stream.unwrap(
    MailClient.MailClient.useSync((client) => client[MAIL_METHODS.sendScheduledSubscribe]({})),
  ).pipe(
    Stream.tap((list) =>
      Effect.sync(() => {
        appAtomRegistry.set(scheduledSendsAtom, sortSoonestFirst(list.scheduled));
      }),
    ),
    Stream.retry(RESUBSCRIBE),
  ),
);

/** Adds a newly scheduled send into the local list right away before the stream tick arrives. */
export function addScheduledOptimistic(item: ScheduledSend) {
  appAtomRegistry.update(scheduledSendsAtom, (current) => {
    const without = current.filter((candidate) => candidate.id !== item.id);
    return sortSoonestFirst([...without, item]);
  });
}

function removeScheduledOptimistic(id: SendId) {
  appAtomRegistry.update(scheduledSendsAtom, (current) =>
    current.filter((candidate) => candidate.id !== id),
  );
}

/**
 * Scheduled sends that lead this list: shown at the top of Inbox (above Flagged) and Drafts,
 * narrowed to one account when the place is split by account.
 */
export function scheduledForSource(
  items: ReadonlyArray<ScheduledSend>,
  source: ListSource,
): ReadonlyArray<ScheduledSend> {
  if (items.length === 0 || source._tag !== "scope") return [];
  const location = locationOf(source.scopeKey);
  if (location._tag !== "place") return [];
  if (location.place !== "inbox" && location.place !== "drafts") return [];
  if (location.accountId === null) return items;
  return items.filter((item) => item.draft.accountId === location.accountId);
}

/**
 * Cancels a scheduled send on the server and returns the removed item, or null if it had already
 * gone out or could not be cancelled.
 */
export async function cancelScheduledSend(id: SendId): Promise<ScheduledSend | null> {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.sendScheduledCancel]({ id })),
  );
  if (Exit.isFailure(exit)) {
    const error = failureOf(exit);
    showToast({
      title: "Couldn't cancel scheduled send",
      description: error instanceof Error ? error.message : "Maildust's server did not answer.",
      tone: "error",
    });
    return null;
  }
  removeScheduledOptimistic(id);
  if (!exit.value.cancelled || exit.value.item === null) {
    showToast({ title: "That message has already been sent" });
    return null;
  }
  return exit.value.item;
}

/** Cancels a scheduled send without reopening it in the composer. */
export async function cancelScheduledOnly(id: SendId): Promise<void> {
  const removed = await cancelScheduledSend(id);
  if (removed === null) return;
  showToast({ title: "Scheduled send cancelled", description: removed.draft.subject });
}
