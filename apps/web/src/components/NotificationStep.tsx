import { ArrowUpRight } from "lucide-react";
import { useEffect } from "react";

import {
  allowNotifications,
  confirmMailNotificationsOff,
  finishNotificationStep,
  giveUpWaitingForAnswer,
  openMailNotificationSettings,
  refreshNotificationSetup,
  type NotificationStepState,
} from "~/state/notifications";

import {
  AppleMailAppIcon,
  GatePlate,
  GateRow,
  GateScreen,
  GateStatusCircle,
  MaildustAppIcon,
  type GateProgress,
} from "./GateScreen";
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

function outcomeNote(permission: PermissionState): string | null {
  switch (permission) {
    case "waiting":
      return "Choose Allow when macOS asks.";
    case "unconfirmed":
      return "macOS didn't confirm the answer. If you chose Allow, you're set.";
    case "declined":
      return "Not allowed. You can turn them on later in System Settings, under Notifications.";
    default:
      return null;
  }
}

function NotificationActions({
  permission,
  mail,
  mailSettingsOpened,
}: {
  readonly permission: PermissionState;
  readonly mail: MailState;
  readonly mailSettingsOpened: boolean;
}) {
  if (permission === "ask" || permission === "waiting") {
    return (
      <>
        <Button tone="main" disabled={permission === "waiting"} onClick={allowNotifications}>
          Allow notifications
        </Button>
        <Button tone="plain" onClick={() => finishNotificationStep("skipped")} data-skip="">
          Skip
        </Button>
      </>
    );
  }
  const maildustDone = permission === "allowed" || permission === "unconfirmed";
  if (maildustDone && mail !== "off") {
    return (
      <>
        <Button tone="main" onClick={openMailNotificationSettings}>
          <span>Open Mail settings</span>
          <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden="true" />
        </Button>
        {mail === "unknown" && mailSettingsOpened ? (
          <Button tone="soft" onClick={confirmMailNotificationsOff}>
            I've turned them off
          </Button>
        ) : null}
        <Button tone="plain" onClick={() => finishNotificationStep("done")} data-continue="">
          Continue
        </Button>
      </>
    );
  }
  return (
    <Button tone="main" onClick={() => finishNotificationStep("done")} data-continue="">
      Continue
    </Button>
  );
}

/** First-run step that enables Maildust notifications and turns off Apple Mail's, holding until Continue. */
export function NotificationStep({
  step,
  progress = null,
}: {
  readonly step: NotificationStepState;
  readonly progress?: GateProgress | null;
}) {
  const permission = permissionState(step);
  const mail = mailState(step);
  const maildustDone = permission === "allowed" || permission === "unconfirmed";
  const mailDone = mail === "off";
  const isWaiting = permission === "waiting";
  const note = outcomeNote(permission);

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
    <GateScreen
      title="Notifications for new mail"
      lead="Turn on notifications for Maildust and turn them off for Apple Mail so each email notifies once."
      progress={progress}
    >
      <GatePlate>
        <GateRow>
          <div className="flex min-w-0 items-center gap-2.5">
            <MaildustAppIcon />
            <div className="flex min-w-0 flex-col">
              <span className="text-ui font-medium leading-[18px] text-fg">Maildust</span>
              <span className="mt-0.5 text-row-meta text-muted">Allow notifications</span>
            </div>
          </div>
          <GateStatusCircle
            done={maildustDone}
            label={
              maildustDone
                ? "Maildust notifications allowed"
                : "Maildust notifications not yet allowed"
            }
          />
        </GateRow>

        <GateRow>
          <div className="flex min-w-0 items-center gap-2.5">
            <AppleMailAppIcon />
            <div className="flex min-w-0 flex-col">
              <span className="text-ui font-medium leading-[18px] text-fg">Apple Mail</span>
              <span className="mt-0.5 text-row-meta text-muted">Turn off notifications</span>
            </div>
          </div>
          <GateStatusCircle
            done={mailDone}
            label={mailDone ? "Apple Mail notifications off" : "Apple Mail notifications still on"}
          />
        </GateRow>
      </GatePlate>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <NotificationActions
          permission={permission}
          mail={mail}
          mailSettingsOpened={step.mailSettingsOpened}
        />
      </div>

      {note === null ? null : (
        <p className="mt-3 text-pretty text-label text-secondary" data-step-outcome="">
          {note}
        </p>
      )}
    </GateScreen>
  );
}
