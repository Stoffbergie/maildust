import { useAtomValue } from "@effect/atom-react";
import type { SendState } from "@mailbridge/contracts";
import { CheckIcon, CircleAlertIcon, FileTextIcon, SendIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import {
  type ComposeDraft,
  discardDraft,
  draftTitle,
  draftsAtom,
  openDraftIdAtom,
  reopenDraft,
} from "~/state/compose";

const SEND_STEPS: Record<SendState["_tag"], { label: string; progress: number }> = {
  queued: { label: "Queued", progress: 0.15 },
  building: { label: "Preparing", progress: 0.35 },
  handingToMail: { label: "Handing to Mail", progress: 0.6 },
  sending: { label: "Sending", progress: 0.85 },
  accepted: { label: "Sent", progress: 1 },
  delivered: { label: "Sent", progress: 1 },
  unconfirmed: { label: "Sent", progress: 1 },
  failed: { label: "Not sent", progress: 1 },
  uncertain: { label: "May have been sent", progress: 1 },
};

function statusLine(draft: ComposeDraft): {
  label: string;
  progress: number | null;
  failed: boolean;
} {
  switch (draft.status._tag) {
    case "submitting":
      return { label: "Queued", progress: 0.1, failed: false };
    case "sending": {
      const step = SEND_STEPS[draft.status.state._tag];
      return { label: step.label, progress: step.progress, failed: false };
    }
    case "sent":
      return { label: "Sent · confirming with Mail", progress: null, failed: false };
    case "failed":
      return { label: "Not sent", progress: null, failed: true };
    case "uncertain":
      return { label: "May have been sent · check Sent", progress: null, failed: true };
    case "editing":
      return { label: "Draft", progress: null, failed: false };
  }
}

function OutboxRow({ draft }: { readonly draft: ComposeDraft }) {
  const status = statusLine(draft);
  const inFlight =
    draft.status._tag === "sending" ||
    draft.status._tag === "submitting" ||
    draft.status._tag === "sent";
  let Icon = FileTextIcon;
  let iconTone = "text-muted-foreground";
  if (status.failed) {
    Icon = CircleAlertIcon;
    iconTone = "text-destructive";
  } else if (draft.status._tag === "sent") {
    Icon = CheckIcon;
    iconTone = "text-success";
  } else if (inFlight) {
    Icon = SendIcon;
    iconTone = "text-primary";
  }
  return (
    <div
      className="group relative flex h-10 items-center pb-1 gap-2 rounded-md pr-1 pl-2 hover:bg-sidebar-row-hover"
      data-outbox-row={draft.status._tag}
    >
      <button
        type="button"
        disabled={inFlight}
        onClick={() => reopenDraft(draft.id)}
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
      >
        <Icon className={cn("size-4 shrink-0", iconTone)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[12px] leading-tight">{draftTitle(draft)}</span>
          <span
            className={cn(
              "truncate text-2xs leading-tight",
              status.failed ? "text-destructive-foreground" : "text-muted-foreground",
            )}
          >
            {status.label}
          </span>
        </span>
      </button>
      {inFlight ? null : (
        <button
          type="button"
          aria-label="Discard draft"
          onClick={() => discardDraft(draft.id)}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-foreground/[0.08] group-hover:opacity-100"
        >
          <XIcon className="size-3" />
        </button>
      )}
      {status.progress === null ? null : (
        <span className="absolute right-2 bottom-1 left-8 h-0.5 overflow-hidden rounded-full bg-foreground/[0.06]">
          <span
            className="block h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${status.progress * 100}%` }}
          />
        </span>
      )}
    </div>
  );
}

/** Messages on their way out, ones that failed, and drafts closed without sending. */
export function Outbox() {
  const drafts = useAtomValue(draftsAtom);
  const openId = useAtomValue(openDraftIdAtom);
  const shown = drafts.filter((draft) => draft.id !== openId);
  if (shown.length === 0) return null;
  return (
    <section
      className="shrink-0 border-border border-t px-2.5 py-2"
      aria-label="Outbox"
      data-outbox=""
    >
      <h3 className="px-2 pb-1 font-semibold text-2xs text-muted-foreground">Outbox</h3>
      <div className="flex flex-col gap-px">
        {shown.map((draft) => (
          <OutboxRow key={draft.id} draft={draft} />
        ))}
      </div>
    </section>
  );
}
