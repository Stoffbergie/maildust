import { useAtomValue } from "@effect/atom-react";

import { cn } from "~/lib/utils";
import { socketStateAtom } from "~/rpc/connectionState";
import { controllerProblemAtom } from "~/state/actions";
import { engineStatusAtom } from "~/state/mail";

/** One quiet line saying whether Mailbridge is live, and what is wrong when it is not. */
export function SidebarStatus() {
  const socket = useAtomValue(socketStateAtom);
  const status = useAtomValue(engineStatusAtom);
  const controllerProblem = useAtomValue(controllerProblemAtom);
  let tone: "ok" | "warn" | "off" = "ok";
  let label = "Up to date";
  if (socket === "reconnecting") {
    tone = "off";
    label = "Reconnecting…";
  } else if (socket === "connecting" || status._tag !== "Success") {
    tone = "off";
    label = "Connecting…";
  } else if (!status.value.mail.running) {
    tone = "warn";
    label = "Mail isn't running";
  } else if (controllerProblem === "automationDenied" || status.value.automation === "denied") {
    tone = "warn";
    label = "Can't control Mail";
  } else if (!status.value.mail.syncing) {
    tone = "warn";
    label = "Mail isn't syncing";
  } else if (status.value.mode === "readOnly") {
    tone = "warn";
    label = "Read-only: nothing is changed or sent";
  } else if (status.value.searchIndex.state === "building") {
    const { indexed, total } = status.value.searchIndex;
    const percent = total === 0 ? 0 : Math.floor((indexed / total) * 100);
    label = `Indexing message text for search · ${percent}%`;
  }
  return (
    <footer
      className="flex h-8 shrink-0 items-center gap-2 border-border border-t px-4 text-2xs text-muted-foreground"
      data-status={tone}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tone === "ok" && "bg-success",
          tone === "warn" && "bg-warning",
          tone === "off" && "bg-faint-foreground",
        )}
      />
      <span className="truncate">{label}</span>
    </footer>
  );
}
