import type { Address, ScheduledSend } from "@maildust/contracts";
import { BellIcon, ClockIcon, PaperclipIcon } from "lucide-react";
import { memo } from "react";

import { displayName, shortName } from "~/lib/addresses";
import { blurActiveElement } from "~/lib/focus";
import { shortWakeTime } from "~/lib/snoozeWords";
import { cn, isMac } from "~/lib/utils";
import { cancelScheduledAndReopen } from "~/state/compose";

import { ExactTime } from "../ExactTime";
import { SenderAvatar } from "../SenderAvatar";
import { MARKER_ICON } from "../ui/icons";

function recipientsLabel(item: ScheduledSend): string {
  const people = [...item.draft.to, ...item.draft.cc, ...item.draft.bcc];
  if (people.length === 1) {
    const first = people[0];
    return first === undefined ? "No recipients" : displayName(first);
  }
  if (people.length > 1) return people.map(shortName).join(", ");
  return "No recipients";
}

function avatarAddressOf(item: ScheduledSend): Address | null {
  return item.draft.to[0] ?? item.draft.cc[0] ?? item.draft.bcc[0] ?? null;
}

function secondLineOf(item: ScheduledSend): string {
  const subject = item.draft.subject.trim();
  if (subject !== "") return subject;
  const firstBodyLine = item.draft.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (firstBodyLine !== undefined) return firstBodyLine;
  return "(No subject)";
}

function ScheduledIcon() {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-soft text-icon"
    >
      <ClockIcon size={14} strokeWidth={1.85} />
    </span>
  );
}

/**
 * One scheduled send at the top of Inbox (above Flagged) or Drafts. Clicking or pressing Enter
 * cancels the schedule and opens the message in the composer right where writing left off.
 */
export const ScheduledRow = memo(function ScheduledRow({
  item,
  menuTarget,
}: {
  readonly item: ScheduledSend;
  readonly menuTarget: boolean;
}) {
  const avatarAddress = avatarAddressOf(item);
  const recipients = recipientsLabel(item);
  const subject = secondLineOf(item);
  const sendLabel = shortWakeTime(new Date(item.sendAt));
  const failed = item.failure !== undefined;
  const statusLabel = failed ? "Failed" : "Scheduled";

  return (
    <div className="h-row-slot pb-0.5">
      <div
        role="button"
        tabIndex={0}
        aria-label={
          failed
            ? `Failed to send: ${recipients}, ${subject}`
            : `Scheduled for ${sendLabel}: ${recipients}, ${subject}`
        }
        title={item.failure}
        data-scheduled-row=""
        data-scheduled-id={item.id}
        data-scheduled-failed={failed || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0 || (isMac && event.ctrlKey)) return;
          event.preventDefault();
          blurActiveElement();
          void cancelScheduledAndReopen(item.id);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          blurActiveElement();
          void cancelScheduledAndReopen(item.id);
        }}
        className={cn(
          "flex h-row cursor-default items-center gap-2.5 rounded-row px-3.5 outline-none focus-visible:ring-2 focus-visible:ring-fg/25",
          menuTarget ? "bg-faint" : "hover:bg-faint",
        )}
      >
        {avatarAddress === null ? (
          <ScheduledIcon />
        ) : (
          <SenderAvatar address={avatarAddress} size={28} />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-5 items-center gap-2">
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-row">
              <span className={cn("shrink-0 font-semibold", failed ? "text-danger" : "text-fg")}>
                {statusLabel}
              </span>
              <span dir="auto" className="truncate text-fg-read">
                {recipients}
              </span>
            </span>
            {item.draft.attachments.length > 0 ? (
              <PaperclipIcon
                {...MARKER_ICON}
                aria-label="Has attachments"
                className="shrink-0 text-secondary"
              />
            ) : null}
            {item.remindAt === undefined ? null : (
              <BellIcon
                {...MARKER_ICON}
                aria-label="Follow-up reminder set"
                className="shrink-0 text-secondary"
                data-scheduled-reminder=""
              />
            )}
            <ClockIcon {...MARKER_ICON} aria-hidden="true" className="shrink-0 text-secondary" />
            <ExactTime iso={item.sendAt} className="tabular shrink-0 text-row-meta text-fg-read">
              {sendLabel}
            </ExactTime>
          </div>
          <p dir="auto" className="truncate text-label text-icon">
            {subject}
          </p>
        </div>
      </div>
    </div>
  );
});
