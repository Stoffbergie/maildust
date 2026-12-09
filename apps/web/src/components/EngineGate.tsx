import { useAtomValue } from "@effect/atom-react";
import type { MailStoreUnavailableReason } from "@maildust/contracts";
import * as Cause from "effect/Cause";
import { ArrowUpRight } from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";

import { isDesktop, openSystemSettings, relaunchApp } from "~/lib/desktop";
import { finishHideMailStep, hideMailStepAtom, needsHideMailStep } from "~/state/hideMailStep";
import { inboxStart } from "~/state/inboxStart";
import { engineStatusAtom } from "~/state/mail";
import { needsNotificationStep, notificationStepAtom } from "~/state/notifications";

import { DayOneStep } from "./DayOneStep";
import {
  GatePlate,
  GateRow,
  GateScreen,
  GateStatusCircle,
  MaildustAppIcon,
  type GateProgress,
} from "./GateScreen";
import { HideMailStep } from "./HideMailStep";
import { NotificationStep } from "./NotificationStep";
import { Button } from "./ui/button";

type OnboardingStep = "fullDiskAccess" | "notifications" | "hideMail" | "dayOne";

const DAY_ONE_RETRY_MILLIS = 1_000;

function FullDiskAccessActions({
  done,
  openedSettings,
  desktop,
  onOpenSettings,
  onContinue,
}: {
  readonly done: boolean;
  readonly openedSettings: boolean;
  readonly desktop: boolean;
  readonly onOpenSettings: () => void;
  readonly onContinue: () => void;
}) {
  if (done) {
    return (
      <Button tone="main" onClick={onContinue} data-continue="">
        Continue
      </Button>
    );
  }
  if (openedSettings && desktop) {
    return (
      <>
        <Button tone="main" onClick={relaunchApp} data-relaunch="">
          Quit and reopen Maildust
        </Button>
        <Button tone="plain" onClick={onOpenSettings}>
          Open Settings again
        </Button>
      </>
    );
  }
  return (
    <>
      <Button tone="main" onClick={onOpenSettings}>
        <span>Open System Settings</span>
        <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden="true" />
      </Button>
      {desktop ? (
        <Button tone="plain" onClick={relaunchApp} data-relaunch="">
          Quit and reopen
        </Button>
      ) : null}
    </>
  );
}

function FullDiskAccessStep({
  done,
  progress = null,
  onContinue,
}: {
  readonly done: boolean;
  readonly progress?: GateProgress | null;
  readonly onContinue: () => void;
}) {
  const desktop = isDesktop();
  const [openedSettings, setOpenedSettings] = useState(false);

  const openSettings = () => {
    setOpenedSettings(true);
    openSystemSettings("fullDiskAccess");
  };

  return (
    <GateScreen
      title="Allow Full Disk Access"
      lead="Maildust reads Apple Mail locally on this Mac. Nothing is uploaded and you never sign in."
      progress={progress}
    >
      <GatePlate>
        <GateRow>
          <div className="flex min-w-0 items-center gap-2.5">
            <MaildustAppIcon />
            <div className="flex min-w-0 flex-col">
              <span className="text-ui font-medium leading-[18px] text-fg">Maildust</span>
              <span className="mt-0.5 truncate text-row-meta text-muted">
                Privacy &amp; Security › Full Disk Access
              </span>
            </div>
          </div>
          <GateStatusCircle
            done={done}
            label={done ? "Full Disk Access granted" : "Full Disk Access required"}
          />
        </GateRow>
      </GatePlate>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <FullDiskAccessActions
          done={done}
          openedSettings={openedSettings}
          desktop={desktop}
          onOpenSettings={openSettings}
          onContinue={onContinue}
        />
      </div>
    </GateScreen>
  );
}

const STORE_PROBLEMS: Record<
  Exclude<MailStoreUnavailableReason, "fullDiskAccessRequired">,
  { readonly title: string; readonly lead: string; readonly canRelaunch: boolean }
> = {
  notFound: {
    title: "Apple Mail isn't set up",
    lead: "Maildust reads the mail Apple Mail keeps on this Mac. Add an account in Mail, let it finish downloading, then reopen Maildust.",
    canRelaunch: true,
  },
  unsupportedSchema: {
    title: "This version of Mail isn't supported yet",
    lead: "Apple Mail changed how it stores mail in this macOS release. Maildust needs an update before it can read it.",
    canRelaunch: false,
  },
  unreadable: {
    title: "Mail's data couldn't be read",
    lead: "Something stopped Maildust from reading Apple Mail's data. Quit and reopen Maildust; if it keeps happening, restart your Mac.",
    canRelaunch: true,
  },
};

interface OnboardingInputs {
  readonly fdaRequired: boolean;
  readonly fdaContinued: boolean;
  readonly storeReadable: boolean;
  readonly notifNeeded: boolean;
  readonly hideMailPending: boolean;
  readonly mailIsNormalApp: boolean;
  readonly dayOneNeeded: boolean;
  readonly seenSteps: ReadonlyArray<OnboardingStep>;
}

function resolveActiveStep(input: OnboardingInputs): OnboardingStep | null {
  if (input.fdaRequired || (input.seenSteps.includes("fullDiskAccess") && !input.fdaContinued)) {
    return "fullDiskAccess";
  }
  if (!input.storeReadable) return null;
  if (input.notifNeeded) return "notifications";
  if (input.hideMailPending && (input.seenSteps.includes("hideMail") || input.mailIsNormalApp)) {
    return "hideMail";
  }
  if (input.dayOneNeeded) return "dayOne";
  return null;
}

function sessionSteps(
  input: OnboardingInputs,
  active: OnboardingStep,
  startLoaded: boolean,
  dayOneContinued: boolean,
): ReadonlyArray<OnboardingStep> {
  const steps: OnboardingStep[] = [];
  const include = (step: OnboardingStep, pending: boolean) => {
    if (step === active || input.seenSteps.includes(step) || pending) steps.push(step);
  };
  include("fullDiskAccess", input.fdaRequired);
  include("notifications", input.notifNeeded);
  include("hideMail", input.hideMailPending && input.mailIsNormalApp);
  include("dayOne", input.dayOneNeeded || (!dayOneContinued && !startLoaded));
  return steps;
}

function progressFor(
  steps: ReadonlyArray<OnboardingStep>,
  active: OnboardingStep,
): GateProgress | null {
  if (steps.length <= 1) return null;
  const current = steps.indexOf(active);
  if (current < 0) return null;
  return { current, total: steps.length };
}

/**
 * Holds the app back behind a minimal stepper while Mail's store cannot be read or first-run
 * setup is unfinished. Once an action is confirmed, each step shows its checkmark and waits for
 * Continue rather than advancing automatically.
 */
export function EngineGate({ children }: { readonly children: React.ReactNode }) {
  const status = useAtomValue(engineStatusAtom);
  const notifStep = useAtomValue(notificationStepAtom);
  const hideMailStep = useAtomValue(hideMailStepAtom);
  const loadedStart = useAtomValue(inboxStart.atom);
  const start = loadedStart.value;

  const [seenSteps, setSeenSteps] = useState<ReadonlyArray<OnboardingStep>>([]);
  const [fdaContinued, setFdaContinued] = useState(false);
  const [dayOneConfirmed, setDayOneConfirmed] = useState(false);
  const [dayOneContinued, setDayOneContinued] = useState(false);

  const fdaRequired =
    status._tag === "Success" &&
    status.value.store._tag === "unavailable" &&
    status.value.store.reason === "fullDiskAccessRequired";
  const storeReadable = status._tag === "Success" && status.value.store._tag === "readable";
  const mailIsNormalApp = status._tag === "Success" && status.value.mail.normalApp;
  const notifNeeded = needsNotificationStep(notifStep);
  const hideMailPending = needsHideMailStep(hideMailStep);
  const dayOneNeeded = start !== null && (!start.decided || dayOneConfirmed) && !dayOneContinued;

  const inputs: OnboardingInputs = {
    fdaRequired,
    fdaContinued,
    storeReadable,
    notifNeeded,
    hideMailPending,
    mailIsNormalApp,
    dayOneNeeded,
    seenSteps,
  };
  const activeStep = resolveActiveStep(inputs);

  if (activeStep !== null && !seenSteps.includes(activeStep)) {
    setSeenSteps([...seenSteps, activeStep]);
  }

  useEffect(() => {
    if (storeReadable) void inboxStart.refresh();
  }, [storeReadable]);

  useEffect(() => {
    if (!storeReadable || start !== null) return;
    const retry = window.setInterval(() => void inboxStart.refresh(), DAY_ONE_RETRY_MILLIS);
    return () => window.clearInterval(retry);
  }, [storeReadable, start]);

  useEffect(() => {
    if (
      !storeReadable ||
      activeStep === "fullDiskAccess" ||
      activeStep === "notifications" ||
      activeStep === "hideMail"
    ) {
      return;
    }
    if (hideMailPending && !mailIsNormalApp && !seenSteps.includes("hideMail")) {
      finishHideMailStep("skipped");
    }
  }, [storeReadable, activeStep, hideMailPending, mailIsNormalApp, seenSteps]);

  if (status._tag === "Failure") {
    const error = Cause.squash(status.cause);
    return (
      <GateScreen
        title="Maildust can't start"
        lead={error instanceof Error ? error.message : "The local mail engine did not answer."}
      >
        {isDesktop() ? (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button tone="main" onClick={relaunchApp} data-relaunch="">
              Quit and reopen
            </Button>
          </div>
        ) : null}
      </GateScreen>
    );
  }

  if (
    status._tag === "Success" &&
    status.value.store._tag === "unavailable" &&
    status.value.store.reason !== "fullDiskAccessRequired"
  ) {
    const problem = STORE_PROBLEMS[status.value.store.reason];
    return (
      <GateScreen title={problem.title} lead={problem.lead}>
        {problem.canRelaunch && isDesktop() ? (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button tone="main" onClick={relaunchApp} data-relaunch="">
              Quit and reopen
            </Button>
          </div>
        ) : null}
      </GateScreen>
    );
  }

  if (activeStep !== null) {
    const progress = progressFor(
      sessionSteps(inputs, activeStep, start !== null, dayOneContinued),
      activeStep,
    );
    switch (activeStep) {
      case "fullDiskAccess":
        return (
          <FullDiskAccessStep
            done={storeReadable}
            progress={progress}
            onContinue={() => setFdaContinued(true)}
          />
        );
      case "notifications":
        return <NotificationStep step={notifStep} progress={progress} />;
      case "hideMail":
        return <HideMailStep mailIsNormalApp={mailIsNormalApp} progress={progress} />;
      case "dayOne":
        return (
          <DayOneStep
            conversations={start?.conversations ?? null}
            confirmed={dayOneConfirmed}
            progress={progress}
            onConfirmed={() => setDayOneConfirmed(true)}
            onContinue={() => setDayOneContinued(true)}
          />
        );
    }
  }

  if (storeReadable && start === null) {
    return <div className="app-drag h-full bg-ground" data-gate="" data-day-one-loading="" />;
  }

  return children;
}
