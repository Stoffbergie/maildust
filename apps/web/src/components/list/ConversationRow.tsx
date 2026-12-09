import type { ConversationSummary } from "@maildust/contracts";
import { headerDisplayText } from "@maildust/shared/encodedWords";
import { rowSubject } from "@maildust/shared/rowSubject";
import { isHeldBack, saysItIsBack } from "@maildust/shared/threadStatus";
import { CalendarIcon, CheckIcon, FlagIcon, PaperclipIcon, SquarePenIcon } from "lucide-react";
import { memo } from "react";
import type * as React from "react";

import { displayName, leadingAddress, shortName } from "~/lib/addresses";
import { returnedLabel, shortWakeTime } from "~/lib/snoozeWords";
import { blurActiveElement } from "~/lib/focus";
import { cn, formatListDate, isMac } from "~/lib/utils";
import { extendPickedTo, openConversation, togglePicked } from "~/state/selection";

import { ExactTime } from "../ExactTime";
import { SenderAvatar } from "../SenderAvatar";
import { MARKER_ICON } from "../ui/icons";

/** A row's height plus the gap below it, which is what the list lays out. */
export const ROW_SLOT_HEIGHT = 54;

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

function subjectLine(row: ConversationSummary): string {
  const subject = headerDisplayText(row.latest.subject);
  if (subject === "") return "(No subject)";
  const inSentOrDrafts = row.recipients !== undefined;
  const senderNames: Array<string> = [];
  if (!inSentOrDrafts && row.latest.fromDisplay !== undefined) {
    senderNames.push(row.latest.fromDisplay);
  }
  if (!inSentOrDrafts && row.latest.from.name !== null) {
    senderNames.push(headerDisplayText(row.latest.from.name));
  }
  const cleaned = rowSubject(subject, {
    senderNames,
    senderAddress: inSentOrDrafts ? null : row.latest.from.address,
    messageCount: row.messageCount,
    receivedAt: new Date(row.latest.receivedAt),
  });
  if (cleaned === "") return "(No subject)";
  return cleaned;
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

/**
 * The row's time slot: when it arrived; under Snoozed, when it wakes; back in the inbox, why it
 * is back, until it is opened.
 */
function TimeSlot({
  row,
  unread,
}: {
  readonly row: ConversationSummary;
  readonly unread: boolean;
}) {
  const mark = row.snooze;
  const className = cn("tabular shrink-0 text-row-meta", unread ? "text-icon" : "text-row-quiet");
  if (mark !== undefined && isHeldBack(mark._tag)) {
    return (
      <ExactTime iso={mark.wakeAt} className={className}>
        {shortWakeTime(new Date(mark.wakeAt))}
      </ExactTime>
    );
  }
  if (mark !== undefined && saysItIsBack(mark._tag)) {
    return (
      <ExactTime iso={mark.wakeAt} className={cn(className, "text-fg-read")}>
        {returnedLabel(mark)}
      </ExactTime>
    );
  }
  return (
    <ExactTime iso={row.latest.receivedAt} className={className}>
      {formatListDate(row.latest.receivedAt)}
    </ExactTime>
  );
}

function PickedMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-full bg-fg text-ground"
    >
      <CheckIcon size={14} strokeWidth={3} />
    </span>
  );
}

/**
 * One conversation in two lines beside the sender's icon: who and when, then the subject. Unread
 * rows are brighter throughout. The open conversation is filled; that is the whole selected state. Picked rows trade the sender's icon
 * for a check, and the row the keyboard is on during a selection carries the hover fill.
 */
export const ConversationRow = memo(function ConversationRow({
  row,
  open,
  focused,
  picked,
  hasDraft,
  menuTarget,
}: {
  readonly row: ConversationSummary;
  readonly open: boolean;
  readonly focused: boolean;
  readonly picked: boolean;
  /** A reply to it is being written and not sent yet. */
  readonly hasDraft: boolean;
  readonly menuTarget: boolean;
}) {
  const unread = row.unreadCount > 0;
  const subject = subjectLine(row);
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
          if (event.button !== 0 || (isMac && event.ctrlKey)) return;
          event.preventDefault();
          blurActiveElement();
          choose(event, row);
        }}
        className={cn(
          "flex h-row items-center gap-2.5 rounded-row px-3.5 outline-none",
          open && !picked && "bg-open",
          picked && "bg-soft",
          !filled && (focused || menuTarget) && "bg-faint",
          !filled && !focused && !menuTarget && "hover:bg-faint",
        )}
      >
        {picked ? <PickedMark /> : <SenderAvatar address={leadingAddress(row)} size={28} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-5 items-center gap-2">
            <span className="flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-nowrap text-row">
              <span
                dir="auto"
                className={cn("truncate", unread ? "font-semibold text-fg" : "text-sender-read")}
              >
                {participantsLabel(row)}
              </span>
              {row.messageCount > 1 ? (
                <span className="tabular shrink-0 pl-1 text-row-meta text-row-quiet">
                  {row.messageCount.toLocaleString()}
                </span>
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
            {unread ? <span className="sr-only">Unread</span> : null}
            <TimeSlot row={row} unread={unread} />
          </div>
          <p
            dir="auto"
            className={cn("truncate text-label", unread ? "text-icon" : "text-row-quiet")}
          >
            {subject}
          </p>
        </div>
      </div>
    </div>
  );
});
