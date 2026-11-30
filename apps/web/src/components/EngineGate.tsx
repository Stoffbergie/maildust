import { useAtomValue } from "@effect/atom-react";
import type { MailStoreUnavailableReason } from "@mailbridge/contracts";
import * as Cause from "effect/Cause";
import { LockKeyholeIcon, MailQuestionIcon, ServerOffIcon } from "lucide-react";
import type * as React from "react";

import { engineStatusAtom } from "~/state/mail";

import { Button } from "./ui/button";

const FULL_DISK_ACCESS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

function GateScreen({
  icon,
  title,
  children,
}: {
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="app-drag flex h-full items-center justify-center bg-background px-6">
      <div className="app-no-drag flex max-w-md flex-col items-start gap-4" data-gate="">
        <div className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground [&_svg]:size-5.5">
          {icon}
        </div>
        <h1 className="font-semibold text-[19px] tracking-tight">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function FullDiskAccessSteps() {
  return (
    <GateScreen icon={<LockKeyholeIcon />} title="Mailbridge needs Full Disk Access">
      <p className="text-[13px] text-muted-foreground leading-relaxed">
        Mailbridge reads the mail Apple Mail already keeps on this Mac. macOS protects that folder,
        so it needs your permission once. Nothing is uploaded and you never sign in.
      </p>
      <ol className="flex flex-col gap-2.5 text-[13px] leading-snug">
        {[
          "Open System Settings, then Privacy & Security.",
          "Choose Full Disk Access.",
          "Turn on Mailbridge. If it is not listed, add it with the + button.",
          "Quit and reopen Mailbridge.",
        ].map((step, index) => (
          <li key={step} className="flex gap-3">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-2xs text-primary tabular-nums">
              {index + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <Button variant="default" render={<a href={FULL_DISK_ACCESS_URL} />}>
        Open Full Disk Access settings
      </Button>
    </GateScreen>
  );
}

const STORE_PROBLEMS: Record<
  Exclude<MailStoreUnavailableReason, "fullDiskAccessRequired">,
  { title: string; body: string }
> = {
  notFound: {
    title: "Apple Mail isn't set up on this Mac",
    body: "Mailbridge works from the mail Apple Mail keeps locally. Add an account in Mail, let it finish downloading, then reopen Mailbridge.",
  },
  unsupportedSchema: {
    title: "This version of Mail isn't supported yet",
    body: "Apple Mail changed how it stores mail in this macOS release. Mailbridge needs an update before it can read it.",
  },
  unreadable: {
    title: "Mail's data couldn't be read",
    body: "Something stopped Mailbridge from reading Apple Mail's data. Quit and reopen Mailbridge; if it keeps happening, restart your Mac.",
  },
};

/** Holds the app back with clear next steps while Mail's store cannot be read. */
export function EngineGate({ children }: { readonly children: React.ReactNode }) {
  const status = useAtomValue(engineStatusAtom);
  if (status._tag === "Failure") {
    const error = Cause.squash(status.cause);
    return (
      <GateScreen icon={<ServerOffIcon />} title="Mailbridge can't start">
        <p className="text-[13px] text-muted-foreground leading-relaxed">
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
      <GateScreen icon={<MailQuestionIcon />} title={problem.title}>
        <p className="text-[13px] text-muted-foreground leading-relaxed">{problem.body}</p>
      </GateScreen>
    );
  }
  return children;
}
