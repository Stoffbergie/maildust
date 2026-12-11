import { Popover } from "@base-ui/react/popover";
import { MAX_SNOOZE_INPUT, parseSnoozeTime, snoozeChoices } from "@maildust/shared/snoozeTimes";
import { daysBetween } from "@maildust/shared/timeWords";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";

import { longDay, shortWakeTime } from "~/lib/snoozeWords";
import { cn } from "~/lib/utils";

import { Tooltip } from "../ui/tooltip";
import { claimComposerEscape } from "./composerEscape";

interface TimeOption {
  readonly id: string;
  readonly label: string;
  readonly time: string | null;
  readonly choose: () => void;
}

function typedDayLabel(when: Date, now: Date): string {
  const days = daysBetween(now, when);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return longDay(when, now);
}

/**
 * Shared composer time picker for Send later and Remind if no reply, using the same natural-time
 * input and choices as Snooze.
 */
export function TimePickerPopover({
  openedAt,
  onOpenChange,
  tooltipLabel,
  triggerAriaLabel,
  triggerClassName,
  triggerDisabled = false,
  triggerDataAttr,
  triggerContent,
  label,
  placeholder = "Fri 3pm, 2 weeks, Jan 5",
  clearLabel,
  onClear,
  onChoose,
  menuId,
}: {
  readonly openedAt: number | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly tooltipLabel: string;
  readonly triggerAriaLabel: string;
  readonly triggerClassName: string;
  readonly triggerDisabled?: boolean;
  readonly triggerDataAttr: string;
  readonly triggerContent: React.ReactNode;
  readonly label: string;
  readonly placeholder?: string;
  readonly clearLabel?: string;
  readonly onClear?: () => void;
  readonly onChoose: (when: Date) => void;
  readonly menuId: string;
}) {
  const open = openedAt !== null;
  const [lastOpenedAt, setLastOpenedAt] = useState(openedAt ?? 0);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const [mounted, setMounted] = useState(open);
  const listboxRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMounted(true);
      setLastOpenedAt(openedAt);
      setQuery("");
      setHighlight(0);
    }
  }

  const anchorTime = openedAt ?? lastOpenedAt;
  const now = new Date(anchorTime);
  const options: Array<TimeOption> = [];
  if ((open || mounted) && anchorTime !== 0) {
    if (query.trim() !== "") {
      const typed = parseSnoozeTime(query, now);
      if (typed !== null) {
        options.push({
          id: "typed",
          label: typedDayLabel(typed, now),
          time: shortWakeTime(typed, now),
          choose: () => onChoose(typed),
        });
      }
    } else {
      for (const choice of snoozeChoices(now, null)) {
        options.push({
          id: choice.id,
          label: choice.label,
          time: shortWakeTime(choice.wakeAt, now),
          choose: () => onChoose(choice.wakeAt),
        });
      }
      if (clearLabel !== undefined && onClear !== undefined) {
        options.push({
          id: "clear",
          label: clearLabel,
          time: null,
          choose: onClear,
        });
      }
    }
  }

  const active = Math.min(highlight, Math.max(0, options.length - 1));
  const activeId = options[active]?.id ?? null;

  useEffect(() => {
    if (!open || activeId === null || !keyboardNav.current) return;
    keyboardNav.current = false;
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-time-option="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  function select(option: TimeOption | undefined) {
    if (option === undefined) return;
    onOpenChange(false);
    option.choose();
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") claimComposerEscape(details.event);
        onOpenChange(next);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) setMounted(false);
      }}
    >
      <Tooltip label={tooltipLabel} side="top">
        <Popover.Trigger
          disabled={triggerDisabled}
          aria-label={triggerAriaLabel}
          className={triggerClassName}
          {...{ [triggerDataAttr]: "" }}
        >
          {triggerContent}
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="z-[130]"
        >
          <Popover.Popup
            className="app-no-drag w-[min(292px,calc(100vw-24px))] origin-(--transform-origin) rounded-popover border border-popover-border bg-popover p-1 text-fg shadow-popover outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:duration-100 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none"
            finalFocus={false}
            data-time-picker-menu={menuId}
          >
            <input
              autoFocus
              value={query}
              maxLength={MAX_SNOOZE_INPUT}
              spellCheck={false}
              autoComplete="off"
              placeholder={placeholder}
              aria-label={label}
              className="h-option w-full select-text border-b border-hairline-strong bg-transparent px-3 text-ui text-fg outline-none placeholder:text-secondary"
              onChange={(event) => {
                keyboardNav.current = true;
                setQuery(event.target.value);
                setHighlight(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  keyboardNav.current = true;
                  setHighlight(Math.min(options.length - 1, active + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  keyboardNav.current = true;
                  setHighlight(Math.max(0, active - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  select(options[active]);
                }
              }}
              data-time-picker-field={menuId}
            />
            {options.length === 0 ? null : (
              <div
                ref={listboxRef}
                role="listbox"
                aria-label={label}
                className="flex max-h-[min(20rem,calc(var(--available-height,320px)-48px))] flex-col gap-0.5 overflow-y-auto overscroll-contain pt-1"
              >
                {options.map((option, index) => (
                  <div
                    key={option.id}
                    role="option"
                    aria-selected={index === active}
                    onPointerMove={() => {
                      keyboardNav.current = false;
                      if (index !== active) setHighlight(index);
                    }}
                    onClick={() => select(option)}
                    className={cn(
                      "flex h-option shrink-0 cursor-default items-center gap-3 rounded-clip px-3",
                      index === active && "bg-popover-chosen",
                    )}
                    data-time-option={option.id}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {option.time === null ? null : (
                      <span className="tabular shrink-0 text-secondary">{option.time}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
