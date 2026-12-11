import type { Address } from "@maildust/contracts";
import { PaperclipIcon, SquarePenIcon } from "lucide-react";
import { memo } from "react";

import { displayName, shortName } from "~/lib/addresses";
import { blurActiveElement } from "~/lib/focus";
import { cn, formatListDate, isMac } from "~/lib/utils";
import { type ComposeDraft, reopenDraft } from "~/state/compose";

import { ExactTime } from "../ExactTime";
import { SenderAvatar } from "../SenderAvatar";
import { MARKER_ICON } from "../ui/icons";

function recipientsLabel(draft: ComposeDraft): string {
  const people = [...draft.to, ...draft.cc, ...draft.bcc];
  if (people.length === 1) {
    const first = people[0];
    return first === undefined ? "No recipients" : displayName(first);
  }
  if (people.length > 1) return people.map(shortName).join(", ");
  if (draft.conversationRow !== null) {
    return (
      draft.conversationRow.latest.fromDisplay ?? displayName(draft.conversationRow.latest.from)
    );
  }
  return "No recipients";
}

function avatarAddressOf(draft: ComposeDraft): Address | null {
  const recipient = draft.to[0] ?? draft.cc[0] ?? draft.bcc[0];
  if (recipient !== undefined) return recipient;
  return draft.conversationRow?.latest.from ?? null;
}

function secondLineOf(draft: ComposeDraft): string {
  const subject = draft.subject.trim();
  if (subject !== "") return subject;
  const firstBodyLine = draft.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (firstBodyLine !== undefined) return firstBodyLine;
  return "(No subject)";
}

function statusTagOf(draft: ComposeDraft): { readonly label: string; readonly danger: boolean } {
  if (draft.status._tag === "failed") return { label: "Failed", danger: true };
  if (draft.status._tag === "uncertain") return { label: "Check Sent", danger: true };
  return { label: "Draft", danger: false };
}

function DraftIcon() {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-soft text-icon"
    >
      <SquarePenIcon size={14} strokeWidth={1.85} />
    </span>
  );
}

/**
 * One unsent draft at the top of the inbox (above Flagged) or Drafts. Clicking or pressing Enter
 * opens it in the composer right where writing left off.
 */
export const DraftRow = memo(function DraftRow({
  draft,
  active,
  menuTarget,
}: {
  readonly draft: ComposeDraft;
  readonly active: boolean;
  readonly menuTarget: boolean;
}) {
  const avatarAddress = avatarAddressOf(draft);
  const recipients = recipientsLabel(draft);
  const subject = secondLineOf(draft);
  const status = statusTagOf(draft);
  const timestampIso = new Date(draft.updatedAt ?? draft.createdAt).toISOString();
  const hasRecipients =
    draft.to.length + draft.cc.length + draft.bcc.length > 0 || draft.conversationRow !== null;

  return (
    <div className="h-row-slot pb-0.5">
      <div
        role="button"
        tabIndex={0}
        aria-label={`${status.label}: ${recipients}, ${subject}`}
        data-draft-row=""
        data-draft-id={draft.id}
        data-open={active || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0 || (isMac && event.ctrlKey)) return;
          event.preventDefault();
          blurActiveElement();
          reopenDraft(draft.id);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          blurActiveElement();
          reopenDraft(draft.id);
        }}
        className={cn(
          "flex h-row cursor-default items-center gap-2.5 rounded-row px-3.5 outline-none focus-visible:ring-2 focus-visible:ring-fg/25",
          active && "bg-open",
          !active && menuTarget && "bg-faint",
          !active && !menuTarget && "hover:bg-faint",
        )}
      >
        {avatarAddress === null ? (
          <DraftIcon />
        ) : (
          <SenderAvatar address={avatarAddress} size={28} />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-5 items-center gap-2">
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-row">
              <span
                className={cn("shrink-0 font-semibold", status.danger ? "text-danger" : "text-fg")}
              >
                {status.label}
              </span>
              <span
                dir="auto"
                className={cn("truncate", hasRecipients ? "text-fg-read" : "text-muted")}
              >
                {recipients}
              </span>
            </span>
            {draft.attachments.length > 0 ? (
              <PaperclipIcon
                {...MARKER_ICON}
                aria-label="Has attachments"
                className="shrink-0 text-secondary"
              />
            ) : null}
            <SquarePenIcon
              {...MARKER_ICON}
              aria-hidden="true"
              className="shrink-0 text-secondary"
            />
            <ExactTime iso={timestampIso} className="tabular shrink-0 text-row-meta text-row-quiet">
              {formatListDate(timestampIso)}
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
