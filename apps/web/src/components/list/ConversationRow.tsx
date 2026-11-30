import type { ConversationSummary } from "@mailbridge/contracts";
import { CalendarIcon, CheckIcon, FlagIcon, PaperclipIcon, SquarePenIcon } from "lucide-react";
import { memo } from "react";
import type * as React from "react";

import { displayName, shortName } from "~/lib/addresses";
import { blurActiveElement } from "~/lib/focus";
import { cn, formatListDate, isMac } from "~/lib/utils";
import { extendPickedTo, openConversation, togglePicked } from "~/state/selection";

import { ExactTime } from "../ExactTime";
import { SenderAvatar } from "../SenderAvatar";
import { MARKER_ICON } from "../ui/icons";

/** A row's height plus the gap below it, which is what the list lays out. */
export const ROW_SLOT_HEIGHT = 70;

function participantsLabel(row: ConversationSummary): string {
  const recipients = row.recipients;
  if (recipients !== undefined) {
    const first = recipients[0];
    if (first === undefined) return "No recipients";
    if (recipients.length === 1) return displayName(first);
    return recipients.map(shortName).join(", ");
  }
  const people = row.participants;
  if (people.length <= 1) return row.latest.fromDisplay ?? displayName(row.latest.from);
  return people.map(shortName).join(", ");
}

/** Whose icon leads the row: the first recipient in Sent and Drafts, else the sender. */
function leadingAddress(row: ConversationSummary) {
  return row.recipients?.[0] ?? row.latest.from;
}

function choose(event: React.PointerEvent, row: ConversationSummary) {
  const toggle = isMac ? event.metaKey : event.ctrlKey;
  if (event.shiftKey) extendPickedTo(row);
  else if (toggle) togglePicked(row);
  else openConversation(row);
}

/** A calendar when the newest message is an invite, else a paperclip when there are files. */
function FilesMarker({ row }: { readonly row: ConversationSummary }) {
  if (row.latest.hasInvite === true) {
    return (
      <CalendarIcon
        {...MARKER_ICON}
        aria-label="Calendar invite"
        className="shrink-0 text-secondary"
        data-invite-marker=""
      />
    );
  }
  if (!row.hasAttachments) return null;
  return (
    <PaperclipIcon
      {...MARKER_ICON}
      aria-label="Has attachments"
      className="shrink-0 text-secondary"
    />
  );
}

function PickedMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-full bg-fg text-ground"
    >
      <CheckIcon size={12} strokeWidth={3} />
    </span>
  );
}

/**
 * One conversation in three lines: who and when, the subject, the first words. The open
 * conversation is filled; that is the whole selected state. Picked rows trade the sender's icon
 * for a check, and the row the keyboard is on during a selection carries the hover fill.
 */
export const ConversationRow = memo(function ConversationRow({
  row,
  open,
  focused,
  picked,
  hasDraft,
}: {
  readonly row: ConversationSummary;
  readonly open: boolean;
  readonly focused: boolean;
  readonly picked: boolean;
  /** A reply to it is being written and not sent yet. */
  readonly hasDraft: boolean;
}) {
  const unread = row.unreadCount > 0;
  const subject = row.latest.subject === "" ? "(No subject)" : row.latest.subject;
  const filled = open || picked;
  return (
    <div className="h-row-slot pb-0.5">
      <div
        role="option"
        aria-selected={open || picked}
        data-conversation-row=""
        data-conversation-id={row.conversationId}
        data-open={open || undefined}
        data-picked={picked || undefined}
        data-unread={unread || undefined}
        tabIndex={-1}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          blurActiveElement();
          choose(event, row);
        }}
        className={cn(
          "flex h-row flex-col rounded-row px-3.5 py-1.5 text-row outline-none",
          filled && "bg-soft",
          !filled && focused && "bg-faint",
          !filled && !focused && "hover:bg-faint",
        )}
      >
        <div className="flex h-5 items-center gap-2">
          {picked ? <PickedMark /> : <SenderAvatar address={leadingAddress(row)} size={20} />}
          <span className="flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-nowrap">
            <span className={cn("truncate", unread ? "font-medium text-fg" : "text-fg-read")}>
              {participantsLabel(row)}
            </span>
            {row.messageCount > 1 ? (
              <span className="tabular shrink-0 pl-1 text-secondary">{row.messageCount}</span>
            ) : null}
          </span>
          {hasDraft ? (
            <SquarePenIcon
              {...MARKER_ICON}
              aria-label="Unsent draft"
              className="shrink-0 text-secondary"
              data-draft-marker=""
            />
          ) : null}
          <FilesMarker row={row} />
          {row.isFlagged ? (
            <FlagIcon
              {...MARKER_ICON}
              aria-label="Flagged"
              className="shrink-0 fill-amber text-amber"
            />
          ) : null}
          {unread ? (
            <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-amber" />
          ) : null}
          <ExactTime
            iso={row.latest.receivedAt}
            className="tabular shrink-0 text-meta text-secondary"
          >
            {formatListDate(row.latest.receivedAt)}
          </ExactTime>
        </div>
        <p className={cn("truncate", unread ? "font-medium text-fg" : "text-fg-read")}>{subject}</p>
        <p className="truncate text-secondary">
          {row.latest.snippet === "" ? " " : row.latest.snippet}
        </p>
      </div>
    </div>
  );
});
