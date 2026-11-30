import type { ConversationSummary } from "@mailbridge/contracts";
import { CheckIcon, FlagIcon, MailIcon, PaperclipIcon, Trash2Icon } from "lucide-react";
import type * as React from "react";

import { displayName, shortName } from "~/lib/addresses";
import { blurActiveElement } from "~/lib/focus";
import { cn, formatListDate, isMac } from "~/lib/utils";
import {
  actOnRows,
  extendPickedTo,
  openConversation,
  togglePicked,
} from "~/state/selection";

import { SenderAvatar } from "./SenderAvatar";
import { Kbd } from "./ui/kbd";
import { Tooltip } from "./ui/tooltip";

export const ROW_HEIGHT = 40;

function participantsLabel(row: ConversationSummary): string {
  const people = row.participants;
  if (people.length <= 1) return displayName(row.latest.from);
  return people.map(shortName).join(", ");
}

function RowAction({
  label,
  shortcut,
  onAct,
  children,
}: {
  readonly label: string;
  readonly shortcut: string;
  readonly onAct: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip label={label} shortcut={<Kbd>{shortcut}</Kbd>}>
      <button
        type="button"
        aria-label={label}
        tabIndex={-1}
        onPointerDown={(event) => {
          event.stopPropagation();
          event.preventDefault();
        }}
        onClick={(event) => {
          event.stopPropagation();
          onAct();
        }}
        className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground [&_svg]:size-[15px]"
      >
        {children}
      </button>
    </Tooltip>
  );
}

function choose(event: React.PointerEvent, row: ConversationSummary) {
  const toggle = isMac ? event.metaKey : event.ctrlKey;
  if (event.shiftKey) extendPickedTo(row);
  else if (toggle) togglePicked(row);
  else openConversation(row);
}

/** One conversation on one line. The keyboard's row is tinted; picked rows carry a check. */
export function ConversationRow({
  row,
  focused,
  picked,
  accountLabel,
}: {
  readonly row: ConversationSummary;
  readonly focused: boolean;
  readonly picked: boolean;
  readonly accountLabel: string | null;
}) {
  const unread = row.unreadCount > 0;
  const subject = row.latest.subject === "" ? "(No subject)" : row.latest.subject;
  return (
    <div
      role="option"
      aria-selected={focused || picked}
      data-conversation-row=""
      data-conversation-id={row.conversationId}
      data-focused={focused || undefined}
      data-unread={unread || undefined}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        blurActiveElement();
        choose(event, row);
      }}
      className={cn(
        "group flex h-10 items-center gap-3 rounded-lg pr-2 pl-3 outline-none",
        picked && "bg-accent-tint-strong",
        focused && !picked && "bg-accent-tint",
        !focused && !picked && "hover:bg-hover",
      )}
    >
      <span className="flex w-2 shrink-0 justify-center" aria-hidden={!picked && !unread}>
        {picked ? <CheckIcon aria-label="Selected" className="size-3.5 text-accent" strokeWidth={3} /> : null}
        {!picked && unread ? <span aria-label="Unread" className="size-[7px] rounded-full bg-accent" /> : null}
      </span>
      <SenderAvatar address={row.latest.from} size={20} />
      <span className="flex w-44 shrink-0 items-baseline gap-1.5 overflow-hidden">
        <span className={cn("truncate", unread ? "font-semibold" : "text-foreground/90")}>
          {participantsLabel(row)}
        </span>
        {row.messageCount > 1 ? (
          <span className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
            {row.messageCount}
          </span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className={cn(unread ? "font-semibold" : "text-foreground/90")}>{subject}</span>
        {row.latest.snippet === "" ? null : (
          <span className="text-muted-foreground"> {row.latest.snippet}</span>
        )}
      </span>
      {row.hasAttachments ? (
        <PaperclipIcon aria-label="Has attachments" className="size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
      {row.isFlagged ? (
        <FlagIcon aria-label="Flagged" className="size-3.5 shrink-0 fill-flag text-flag" />
      ) : null}
      {accountLabel === null ? null : (
        <span className="w-24 shrink-0 truncate text-right text-[12px] text-muted-foreground">
          {accountLabel}
        </span>
      )}
      <span className="relative flex h-7 w-[116px] shrink-0 items-center justify-end">
        <span className="text-[12px] text-muted-foreground tabular-nums group-hover:invisible">
          {formatListDate(row.latest.receivedAt)}
        </span>
        <span className="invisible absolute inset-0 flex items-center justify-end gap-0.5 group-hover:visible">
          <RowAction label="Done" shortcut="E" onAct={() => actOnRows({ _tag: "archive" }, [row])}>
            <CheckIcon />
          </RowAction>
          <RowAction label="Trash" shortcut="#" onAct={() => actOnRows({ _tag: "trash" }, [row])}>
            <Trash2Icon />
          </RowAction>
          <RowAction
            label={row.isFlagged ? "Unflag" : "Flag"}
            shortcut="S"
            onAct={() => actOnRows({ _tag: row.isFlagged ? "unflag" : "flag" }, [row])}
          >
            <FlagIcon />
          </RowAction>
          <RowAction
            label={unread ? "Mark read" : "Mark unread"}
            shortcut="U"
            onAct={() => actOnRows({ _tag: unread ? "markRead" : "markUnread" }, [row])}
          >
            <MailIcon />
          </RowAction>
        </span>
      </span>
    </div>
  );
}
