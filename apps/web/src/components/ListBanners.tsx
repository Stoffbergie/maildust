import { useAtomValue } from "@effect/atom-react";
import { CircleAlertIcon, WifiOffIcon } from "lucide-react";
import type * as React from "react";

import { cn } from "~/lib/utils";
import { socketStateAtom } from "~/rpc/connectionState";
import { controllerProblemAtom } from "~/state/actions";
import { engineStatusAtom } from "~/state/mail";

function Banner({
  tone,
  icon,
  title,
  children,
  delayed = false,
}: {
  readonly tone: "neutral" | "warning";
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly children?: React.ReactNode;
  readonly delayed?: boolean;
}) {
  return (
    <div
      role="status"
      data-banner={tone}
      className={cn(
        "mx-2.5 mb-2 flex shrink-0 gap-2.5 rounded-lg border px-3 py-2 text-xs transition-opacity duration-200 starting:opacity-0",
        delayed && "delay-500",
        tone === "warning" ? "border-warning/30 bg-warning-surface" : "border-border bg-muted",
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
      </div>
    </div>
  );
}

/** What stops Mailbridge from being fully live, shown above the list it affects. */
export function ListBanners() {
  const socket = useAtomValue(socketStateAtom);
  const status = useAtomValue(engineStatusAtom);
  const controllerProblem = useAtomValue(controllerProblemAtom);
  if (socket === "reconnecting") {
    return (
      <Banner tone="neutral" icon={<WifiOffIcon />} title="Reconnecting…" delayed>
        Lost the connection to Mailbridge's engine. What you see may be out of date.
      </Banner>
    );
  }
  if (status._tag === "Success" && !status.value.mail.running) {
    return (
      <Banner tone="warning" icon={<CircleAlertIcon />} title="Apple Mail isn't running">
        You can read and search. New mail, changes and sending wait until Mail is open.
      </Banner>
    );
  }
  if (controllerProblem === "automationDenied") {
    return (
      <Banner tone="warning" icon={<CircleAlertIcon />} title="Mailbridge can't control Mail">
        Open System Settings, Privacy & Security, Automation, and turn on Mail under Mailbridge.
      </Banner>
    );
  }
  return null;
}
