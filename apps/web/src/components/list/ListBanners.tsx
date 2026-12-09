import { useAtomValue } from "@effect/atom-react";
import type * as React from "react";

import { isDesktop, openSystemSettings } from "~/lib/desktop";
import { cn } from "~/lib/utils";
import { socketStateAtom } from "~/rpc/connectionState";
import { controllerProblemAtom } from "~/state/actions";
import { startMail, startingMailAtom } from "~/state/engine";
import { engineStatusAtom } from "~/state/mail";

import { Button } from "../ui/button";
import { StableLabel } from "../ui/stable-label";

function Banner({
  title,
  children,
  action,
  delayed = false,
}: {
  readonly title: string;
  readonly children?: React.ReactNode;
  readonly action?: React.ReactNode;
  readonly delayed?: boolean;
}) {
  return (
    <div
      role="status"
      data-banner=""
      className={cn(
        "mx-2.5 mb-2 flex shrink-0 flex-col gap-1 border-b border-hairline px-3.5 pt-2 pb-4 transition-opacity duration-200 ease-(--ease-out-quick) starting:opacity-0",
        delayed && "delay-500",
      )}
    >
      <p className="font-medium text-fg">{title}</p>
      {children === undefined ? null : (
        <p className="text-pretty text-label text-secondary">{children}</p>
      )}
      {action === undefined ? null : <div className="pt-2">{action}</div>}
    </div>
  );
}

/** What stops Maildust from being fully live, shown above the list it affects. */
export function ListBanners() {
  const socket = useAtomValue(socketStateAtom);
  const status = useAtomValue(engineStatusAtom);
  const controllerProblem = useAtomValue(controllerProblemAtom);
  const startingMail = useAtomValue(startingMailAtom);
  if (socket === "reconnecting") {
    return (
      <Banner title="Reconnecting…" delayed>
        Lost the connection to Maildust's engine. What you see may be out of date.
      </Banner>
    );
  }
  if (status._tag !== "Success") return null;
  const engine = status.value;
  if (!engine.mail.running) {
    const canStart = engine.mode === "live";
    return (
      <Banner
        title="Apple Mail isn't running"
        action={
          canStart ? (
            <Button onClick={() => void startMail()} disabled={startingMail} data-start-mail="">
              <StableLabel
                labels={["Start Mail in the background", "Starting Mail…"]}
                shown={startingMail ? "Starting Mail…" : "Start Mail in the background"}
              />
            </Button>
          ) : undefined
        }
      >
        You can read and search. New mail, changes and sending wait until Mail runs. It starts
        hidden and stays out of your way.
      </Banner>
    );
  }
  if (engine.mode === "readOnly") {
    return (
      <Banner title="Read-only">
        Maildust is reading your mail without changing it. Settling, flagging, moving and sending
        are off.
      </Banner>
    );
  }
  if (engine.automation === "denied" || controllerProblem === "automationDenied") {
    return (
      <Banner
        title="Maildust can't control Mail"
        action={
          isDesktop() ? (
            <Button onClick={() => openSystemSettings("automation")}>
              Open Automation settings
            </Button>
          ) : undefined
        }
      >
        In System Settings, Privacy & Security, Automation, turn on Mail under Maildust. Until then
        you can read and search, but not change or send mail.
      </Banner>
    );
  }
  return null;
}
