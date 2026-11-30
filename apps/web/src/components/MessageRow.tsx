import type { MessageSummary } from "@mailbridge/contracts";
import { FlagIcon, PaperclipIcon } from "lucide-react";

import { displayName } from "~/lib/addresses";
import { cn, formatListDate, isMac } from "~/lib/utils";
import { prefetchMessage } from "~/state/reader";
import { extendSelectionTo, selectOnly, toggleInSelection } from "~/state/selection";
import { setFocusRegion } from "~/state/ui";

export const ROW_HEIGHT = 70;
const HOVER_PREFETCH_MILLIS = 60;

let hoverTimer: ReturnType<typeof setTimeout> | undefined;

function choose(event: React.PointerEvent | React.KeyboardEvent, message: MessageSummary) {
  setFocusRegion("list");
  const toggle = isMac ? event.metaKey : event.ctrlKey;
  if (event.shiftKey) extendSelectionTo(message);
  else if (toggle) toggleInSelection(message);
  else selectOnly(message);
}

export function MessageRow({
  message,
  selected,
  listFocused,
  showAccount,
  accountName,
}: {
  readonly message: MessageSummary;
  readonly selected: boolean;
  readonly listFocused: boolean;
  readonly showAccount: boolean;
  readonly accountName: string | undefined;
}) {
  const strong = selected && listFocused;
  const unread = !message.isRead;
  let subjectTone = "text-foreground/90";
  if (strong) subjectTone = "";
  else if (unread) subjectTone = "text-foreground";
  return (
    <div
      role="option"
      aria-selected={selected}
      data-message-row=""
      data-message-id={message.id}
      data-unread={unread || undefined}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const list = event.currentTarget.closest<HTMLElement>("[role=listbox]");
        list?.focus({ preventScroll: true });
        choose(event, message);
      }}
      onPointerEnter={() => {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => prefetchMessage(message), HOVER_PREFETCH_MILLIS);
      }}
      onPointerLeave={() => clearTimeout(hoverTimer)}
      className="h-[70px] px-1.5 py-px outline-none"
    >
      <div
        className={cn(
          "relative flex h-full gap-1.5 rounded-md py-2 pr-3 pl-1",
          strong && "bg-selection text-selection-foreground",
          selected && !listFocused && "bg-selection-muted",
        )}
      >
        <div className="flex w-3.5 shrink-0 flex-col items-center pt-[5px]">
          {unread ? (
            <span
              aria-label="Unread"
              className={cn(
                "size-2 rounded-full",
                strong ? "bg-selection-foreground" : "bg-unread",
              )}
            />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-baseline gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13px] leading-[18px]",
                unread ? "font-semibold" : "font-medium",
              )}
            >
              {displayName(message.from)}
            </span>
            <span
              className={cn(
                "flex shrink-0 items-center gap-1 text-xs leading-[18px] tabular-nums",
                strong ? "text-selection-foreground/85" : "text-muted-foreground",
              )}
            >
              {message.hasAttachments ? (
                <PaperclipIcon aria-label="Has attachments" className="size-3" />
              ) : null}
              {formatListDate(message.receivedAt)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-[13px] leading-[18px]", subjectTone)}>
              {message.subject === "" ? "(No subject)" : message.subject}
            </span>
            {message.isFlagged ? (
              <FlagIcon
                aria-label="Flagged"
                className={cn("size-3 shrink-0", strong ? "fill-current" : "fill-flag text-flag")}
              />
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs leading-[17px]",
                strong ? "text-selection-foreground/80" : "text-muted-foreground",
              )}
            >
              {message.snippet}
            </span>
            {showAccount && accountName !== undefined ? (
              <span
                className={cn(
                  "shrink-0 text-2xs leading-[17px]",
                  strong ? "text-selection-foreground/75" : "text-faint-foreground",
                )}
              >
                {accountName}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
