import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";
import type * as React from "react";

import {
  allowNotifications,
  confirmMailNotificationsOff,
  finishNotificationStep,
  giveUpWaitingForAnswer,
  needsNotificationStep,
  notificationStepAtom,
  openMailNotificationSettings,
  refreshNotificationSetup,
  type NotificationStepState,
} from "~/state/notifications";

import { GateScreen } from "./GateScreen";
import { Button } from "./ui/button";

const RECHECK_MILLIS = 1500;
const ANSWER_WAIT_MILLIS = 10_000;

type PermissionState = "ask" | "waiting" | "unconfirmed" | "allowed" | "declined";
type MailState = "on" | "off" | "unknown";

function permissionState(step: NotificationStepState): PermissionState {
  const permission = step.setup?.permission;
  if (permission === "allowed") return "allowed";
  if (permission === "denied") return "declined";
  if (step.askedNow && step.answerUnconfirmed) return "unconfirmed";
  if (step.askedNow) return "waiting";
  return "ask";
}

function mailState(step: NotificationStepState): MailState {
  if (step.mailTurnedOff) return "off";
  const mail = step.setup?.mail;
  if (mail === "allowed") return "on";
  if (mail === "denied" || mail === "notAsked") return "off";
  return "unknown";
}

function StepItem({
  number,
  text,
  children,
}: {
  readonly number: number;
  readonly text: string;
  readonly children: React.ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span className="tabular w-4 shrink-0 text-secondary">{number}</span>
      <div className="flex flex-col items-start gap-2.5">
        <span className="text-fg-read">{text}</span>
        {children}
      </div>
    </li>
  );
}

function Outcome({ children }: { readonly children: React.ReactNode }) {
  return (
    <p className="text-pretty text-label text-secondary" data-step-outcome="">
      {children}
    </p>
  );
}

function PermissionAction({ state }: { readonly state: PermissionState }) {
  switch (state) {
    case "ask":
      return (
        <div className="flex flex-wrap gap-2">
          <Button onClick={allowNotifications}>Allow notifications</Button>
          <Button tone="plain" onClick={() => finishNotificationStep("skipped")} data-skip="">
            Skip
          </Button>
        </div>
      );
    case "waiting":
      return <Outcome>Choose Allow when macOS asks.</Outcome>;
    case "unconfirmed":
      return <Outcome>macOS didn't confirm the answer. If you chose Allow, you're set.</Outcome>;
    case "allowed":
      return <Outcome>Allowed.</Outcome>;
    case "declined":
      return (
        <Outcome>
          Not allowed. You can turn them on later in System Settings, under Notifications.
        </Outcome>
      );
  }
}

function MailAction({
  state,
  settingsOpened,
}: {
  readonly state: MailState;
  readonly settingsOpened: boolean;
}) {
  if (state === "off") return <Outcome>Off.</Outcome>;
  return (
    <div className="flex flex-wrap gap-2">
      <Button tone={settingsOpened ? "plain" : "soft"} onClick={openMailNotificationSettings}>
        Open Mail's notification settings
      </Button>
      {state === "unknown" && settingsOpened ? (
        <Button onClick={confirmMailNotificationsOff}>I've turned them off</Button>
      ) : null}
    </div>
  );
}

function NotificationSetupScreen({ step }: { readonly step: NotificationStepState }) {
  const permission = permissionState(step);
  const mail = mailState(step);
  const showsMailStep = permission === "allowed" || permission === "unconfirmed";
  const isWaiting = permission === "waiting";

  useEffect(() => {
    refreshNotificationSetup();
    window.addEventListener("focus", refreshNotificationSetup);
    return () => window.removeEventListener("focus", refreshNotificationSetup);
  }, []);

  useEffect(() => {
    if (!isWaiting) return;
    const recheck = window.setInterval(refreshNotificationSetup, RECHECK_MILLIS);
    const giveUp = window.setTimeout(giveUpWaitingForAnswer, ANSWER_WAIT_MILLIS);
    return () => {
      window.clearInterval(recheck);
      window.clearTimeout(giveUp);
    };
  }, [isWaiting]);

  return (
    <GateScreen title="Notifications for new mail">
      <p className="text-pretty text-body text-secondary">
        Maildust can tell you when new mail arrives. Clicking a notification opens that email here.
      </p>
      <ol className="flex flex-col gap-5 py-1">
        <StepItem number={1} text="Let Maildust send notifications.">
          <PermissionAction state={permission} />
        </StepItem>
        {showsMailStep ? (
          <StepItem
            number={2}
            text="Turn off Allow notifications for Apple Mail, so each email reaches you once."
          >
            <MailAction state={mail} settingsOpened={step.mailSettingsOpened} />
          </StepItem>
        ) : null}
      </ol>
      {permission === "ask" || isWaiting ? null : (
        <Button onClick={() => finishNotificationStep("done")} data-continue="">
          Continue
        </Button>
      )}
    </GateScreen>
  );
}

/**
 * Shows the notification step once, before the app, until it is finished or skipped, and only
 * once Mail's store is known to be readable.
 */
export function NotificationStep({
  storeReadable,
  children,
}: {
  readonly storeReadable: boolean;
  readonly children: React.ReactNode;
}) {
  const step = useAtomValue(notificationStepAtom);
  if (!storeReadable || !needsNotificationStep(step)) return children;
  return <NotificationSetupScreen step={step} />;
}
