import { useAtomValue } from "@effect/atom-react";
import type { MailStoreUnavailableReason } from "@maildust/contracts";
import * as Cause from "effect/Cause";
import type * as React from "react";

import { isDesktop, openSystemSettings, relaunchApp } from "~/lib/desktop";
import { engineStatusAtom } from "~/state/mail";

import { GateScreen } from "./GateScreen";
import { DayOneStep } from "./DayOneStep";
import { NotificationStep } from "./NotificationStep";
import { Button } from "./ui/button";

function FullDiskAccessSteps() {
  const desktop = isDesktop();
  const steps = [
    "Open System Settings, then Privacy & Security, then Full Disk Access.",
    desktop
      ? "Turn on Maildust. If it isn't in the list, add it with the + button below the list and choose Maildust."
      : "Turn on the app this page runs in, such as your browser or terminal.",
    "Come back here. Maildust checks every few seconds and opens your mail on its own.",
  ];
  return (
    <GateScreen title="Maildust needs Full Disk Access">
      <p className="text-pretty text-body text-secondary">
        Maildust reads the mail Apple Mail already keeps on this Mac. macOS protects that folder, so
        it needs your permission once. Nothing is uploaded and you never sign in.
      </p>
      <ol className="flex flex-col gap-2 py-1">
        {steps.map((step, index) => (
          <li key={step} className="flex gap-3 text-fg-read">
            <span className="tabular w-4 shrink-0 text-secondary">{index + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => openSystemSettings("fullDiskAccess")}>
          Open Full Disk Access settings
        </Button>
        {desktop ? (
          <Button tone="plain" onClick={relaunchApp} data-relaunch="">
            Quit and reopen Maildust
          </Button>
        ) : null}
      </div>
      {desktop ? (
        <p className="text-pretty text-label text-secondary">
          If macOS says Maildust must quit before the change applies, or nothing happens a few
          seconds after you turn it on, quit and reopen it with the button above.
        </p>
      ) : null}
    </GateScreen>
  );
}

const STORE_PROBLEMS: Record<
  Exclude<MailStoreUnavailableReason, "fullDiskAccessRequired">,
  { title: string; body: string }
> = {
  notFound: {
    title: "Apple Mail isn't set up on this Mac",
    body: "Maildust works from the mail Apple Mail keeps locally. Add an account in Mail, let it finish downloading, then reopen Maildust.",
  },
  unsupportedSchema: {
    title: "This version of Mail isn't supported yet",
    body: "Apple Mail changed how it stores mail in this macOS release. Maildust needs an update before it can read it.",
  },
  unreadable: {
    title: "Mail's data couldn't be read",
    body: "Something stopped Maildust from reading Apple Mail's data. Quit and reopen Maildust; if it keeps happening, restart your Mac.",
  },
};

/**
 * Holds the app back with clear next steps while Mail's store cannot be read, then meets the user
 * once with the step that sets up new-mail notifications, then once with where the inbox starts.
 */
export function EngineGate({ children }: { readonly children: React.ReactNode }) {
  const status = useAtomValue(engineStatusAtom);
  if (status._tag === "Failure") {
    const error = Cause.squash(status.cause);
    return (
      <GateScreen title="Maildust can't start">
        <p className="text-pretty text-body text-secondary">
          {error instanceof Error ? error.message : "The local mail engine did not answer."}
        </p>
      </GateScreen>
    );
  }
  if (status._tag === "Success" && status.value.store._tag === "unavailable") {
    const reason = status.value.store.reason;
    if (reason === "fullDiskAccessRequired") return <FullDiskAccessSteps />;
    const problem = STORE_PROBLEMS[reason];
    return (
      <GateScreen title={problem.title}>
        <p className="text-pretty text-body text-secondary">{problem.body}</p>
      </GateScreen>
    );
  }
  const storeReadable = status._tag === "Success" && status.value.store._tag === "readable";
  return (
    <NotificationStep storeReadable={storeReadable}>
      <DayOneStep storeReadable={storeReadable}>{children}</DayOneStep>
    </NotificationStep>
  );
}
