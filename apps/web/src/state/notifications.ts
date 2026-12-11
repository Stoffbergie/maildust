import type { DesktopNotificationSetup } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { openSystemSettings } from "../lib/desktop";
import { showToast } from "../lib/toasts";
import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { goToPlace } from "./places";
import { openConversationAtom } from "./selection";

const STEP_KEY = "setup.notifications";

export type NotificationStepOutcome = "done" | "skipped";

export interface NotificationStepState {
  /** Whether the step was finished or skipped, on this run or an earlier one. */
  readonly finished: boolean;
  readonly setup: DesktopNotificationSetup | null;
  /** The user pressed the button that lets macOS ask. */
  readonly askedNow: boolean;
  /** macOS's answer could not be read in time after asking. */
  readonly answerUnconfirmed: boolean;
  readonly mailSettingsOpened: boolean;
  /** The user says Mail's notifications are off, where the app cannot tell. */
  readonly mailTurnedOff: boolean;
}

function wasFinished(): boolean {
  const stored = readUiState(STEP_KEY);
  return stored === "done" || stored === "skipped";
}

/** The first-run step that sets up new-mail notifications, shown once, desktop only. */
export const notificationStepAtom = Atom.make<NotificationStepState>({
  finished: wasFinished(),
  setup: null,
  askedNow: false,
  answerUnconfirmed: false,
  mailSettingsOpened: false,
  mailTurnedOff: false,
}).pipe(Atom.keepAlive);

function update(patch: Partial<NotificationStepState>) {
  appAtomRegistry.update(notificationStepAtom, (current) => ({ ...current, ...patch }));
}

export function needsNotificationStep(step: NotificationStepState): boolean {
  return window.maildustDesktop !== undefined && !step.finished;
}

export function refreshNotificationSetup(): void {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return;
  void desktop.getNotificationSetup().then((setup) => update({ setup }));
}

/** Only from the step's button: the first time, macOS shows its own prompt. */
export function allowNotifications(): void {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return;
  update({ askedNow: true });
  void desktop.allowNotifications().then((setup) => update({ setup }));
}

/** Stops waiting for macOS's answer and lets the user carry on. */
export function giveUpWaitingForAnswer(): void {
  update({ answerUnconfirmed: true });
}

export function openMailNotificationSettings(): void {
  update({ mailSettingsOpened: true });
  openSystemSettings("mailNotifications");
}

export function confirmMailNotificationsOff(): void {
  update({ mailTurnedOff: true });
}

export function finishNotificationStep(outcome: NotificationStepOutcome): void {
  writeUiState(STEP_KEY, outcome);
  update({ finished: true });
}

/**
 * Tells the desktop shell which conversation is open, so mail arriving in it while it is in front
 * does not notify, and opens the inbox when a notification about several emails is clicked.
 */
export function startNotificationBridge(): () => void {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return () => undefined;
  let reported = appAtomRegistry.get(openConversationAtom)?.row.conversationId ?? null;
  desktop.reportOpenConversation(reported);
  const stopReporting = appAtomRegistry.subscribe(openConversationAtom, (open) => {
    const conversationId = open?.row.conversationId ?? null;
    if (conversationId === reported) return;
    reported = conversationId;
    desktop.reportOpenConversation(conversationId);
  });
  const stopOpening = desktop.onOpenInbox(() => goToPlace("inbox"));
  return () => {
    stopReporting();
    stopOpening();
  };
}

const PEOPLE_ONLY_NOTIFICATIONS_KEY = "notifications.peopleOnly";

/** Whether desktop new-mail notifications skip automated/bulk senders. */
export const peopleOnlyNotificationsAtom = Atom.make<boolean>(
  readUiState(PEOPLE_ONLY_NOTIFICATIONS_KEY) === true,
).pipe(Atom.keepAlive);

export function togglePeopleOnlyNotifications(): void {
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
