import { useAtomValue } from "@effect/atom-react";
import { CircleAlertIcon, WifiOffIcon } from "lucide-react";
import type * as React from "react";

import { isDesktop, openSystemSettings } from "~/lib/desktop";
import { cn } from "~/lib/utils";
import { socketStateAtom } from "~/rpc/connectionState";
import { controllerProblemAtom } from "~/state/actions";
import { startMail, startingMailAtom } from "~/state/engine";
import { engineStatusAtom } from "~/state/mail";

import { Button } from "./ui/button";

function Banner({
  tone,
  icon,
  title,
  children,
  action,
  delayed = false,
}: {
  readonly tone: "neutral" | "warning";
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly children?: React.ReactNode;
  readonly action?: React.ReactNode;
  readonly delayed?: boolean;
}) {
  return (
    <div
      role="status"
      data-banner={tone}
      className={cn(
        "mx-2.5 mb-2 flex shrink-0 gap-2.5 rounded-lg border px-3 py-2 text-[13px] transition-opacity duration-200 starting:opacity-0",
        delayed && "delay-500",
        tone === "warning" ? "border-warning/30 bg-warning-surface" : "border-hairline bg-key",
      )}
    >
      <span
        className={cn(
          "mt-px shrink-0 [&_svg]:size-3.5",
          tone === "warning" ? "text-warning-foreground" : "text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="font-medium">{title}</p>
        {children === undefined ? null : (
          <p className="text-muted-foreground leading-snug">{children}</p>
        )}
        {action === undefined ? null : <div className="mt-1.5">{action}</div>}
      </div>
    </div>
  );
}

/** What stops Mailbridge from being fully live, shown above the list it affects. */
export function ListBanners() {
  const socket = useAtomValue(socketStateAtom);
  const status = useAtomValue(engineStatusAtom);
  const controllerProblem = useAtomValue(controllerProblemAtom);
  const startingMail = useAtomValue(startingMailAtom);
  if (socket === "reconnecting") {
    return (
      <Banner tone="neutral" icon={<WifiOffIcon />} title="Reconnecting…" delayed>
        Lost the connection to Mailbridge's engine. What you see may be out of date.
      </Banner>
    );
  }
  if (status._tag !== "Success") return null;
  const engine = status.value;
  if (!engine.mail.running) {
    const canStart = engine.mode === "live";
    return (
      <Banner
        tone="warning"
        icon={<CircleAlertIcon />}
        title="Apple Mail isn't running"
        action={
          canStart ? (
            <Button
              size="sm"
              onClick={() => void startMail()}
              disabled={startingMail}
              data-start-mail=""
            >
              {startingMail ? "Starting Mail…" : "Start Mail in the background"}
            </Button>
          ) : undefined
        }
      >
        You can read and search. New mail, changes and sending wait until Mail runs. It starts
        hidden and stays out of your way.
      </Banner>
    );
  }
  if (engine.automation === "denied" || controllerProblem === "automationDenied") {
    return (
      <Banner
        tone="warning"
        icon={<CircleAlertIcon />}
        title="Mailbridge can't control Mail"
        action={
          isDesktop() ? (
            <Button size="sm" onClick={() => openSystemSettings("automation")}>
              Open Automation settings
            </Button>
          ) : undefined
        }
      >
        In System Settings, Privacy & Security, Automation, turn on Mail under Mailbridge. Until
        then you can read and search, but not change or send mail.
      </Banner>
    );
  }
  return null;
}
