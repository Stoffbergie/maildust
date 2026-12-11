import type { ConversationSummary } from "@maildust/contracts";
import { isAutomatedConversation } from "@maildust/shared/senderKind";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { isInboxSource } from "./inboxOrder";
import type { ListSource } from "./scopes";

export type InboxFilter = "all" | "people" | "automated";

const PEOPLE_ONLY_NOTIFICATIONS_KEY = "notifications.peopleOnly";

/** Quiet inbox triage filter: all mail, people only, or automated/newsletters only. */
export const inboxFilterAtom = Atom.make<InboxFilter>("all").pipe(Atom.keepAlive);

export function setInboxFilter(filter: InboxFilter) {
  appAtomRegistry.set(inboxFilterAtom, filter);
}

/**
 * Filters inbox conversations by sender kind. Non-inbox lists and search results are never
 * filtered; in People view, flagged conversations stay visible because the owner pinned them.
 */
export function filterInboxRows(
  rows: ReadonlyArray<ConversationSummary>,
  source: ListSource,
  filter: InboxFilter,
): ReadonlyArray<ConversationSummary> {
  if (filter === "all" || !isInboxSource(source)) return rows;
  if (filter === "people") {
    return rows.filter((row) => row.isFlagged || !isAutomatedConversation(row));
  }
  return rows.filter((row) => !row.isFlagged && isAutomatedConversation(row));
}

/** Whether new-mail notifications on the desktop ignore automated/bulk senders. */
export const peopleOnlyNotificationsAtom = Atom.make(
  readUiState(PEOPLE_ONLY_NOTIFICATIONS_KEY) === true,
).pipe(Atom.keepAlive);

export function togglePeopleOnlyNotifications() {
  const next = !appAtomRegistry.get(peopleOnlyNotificationsAtom);
  appAtomRegistry.set(peopleOnlyNotificationsAtom, next);
  writeUiState(PEOPLE_ONLY_NOTIFICATIONS_KEY, next);
  showToast({
    title: next ? "Notifications set to people only" : "Notifications set to all inbox mail",
  });
}

export function peopleOnlyNotificationsState(): string {
  return appAtomRegistry.get(peopleOnlyNotificationsAtom) ? "On" : "Off";
}
