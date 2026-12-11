import { useAtomValue } from "@effect/atom-react";
import { Popover } from "@base-ui/react/popover";
import type { SnoozeReason } from "@maildust/contracts";
import { MAX_SNOOZE_INPUT, parseSnoozeTime, snoozeChoices } from "@maildust/shared/snoozeTimes";
import { daysBetween } from "@maildust/shared/timeWords";
import { ClockIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { blurActiveElement } from "~/lib/focus";
import { longDay, shortWakeTime } from "~/lib/snoozeWords";
import { cn } from "~/lib/utils";
import { visibleMailboxesAtom } from "~/state/mail";
import { openLatestDetailAtom } from "~/state/openMessage";
import {
  type SnoozeMode,
  areSnoozed,
  cancelSnoozes,
  returnToInbox,
  setSnoozeMenuOpen,
  snoozeMenuAtom,
  snoozeModeFor,
  snoozeTargets,
  targetKeyOf,
} from "~/state/snooze";
import {
  openConversationAtom,
  resolvedSelectionAtom,
  targetRows,
  targetRowsOf,
} from "~/state/selection";

import { ICON } from "../ui/icons";
import { Tooltip } from "../ui/tooltip";

interface SnoozeOption {
  readonly id: string;
  readonly label: string;
  /** The resolved time at the right; absent for "Back to inbox". */
  readonly time: string | null;
  readonly choose: () => void;
}

function typedDayLabel(wakeAt: Date, now: Date): string {
  const days = daysBetween(now, wakeAt);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return longDay(wakeAt, now);
}

function snoozeOption(id: string, label: string, wakeAt: Date, reason: SnoozeReason, now: Date) {
  return {
    id,
    label,
    time: shortWakeTime(wakeAt, now),
    choose: () => snoozeTargets(wakeAt, reason),
  };
}

/**
 * What the menu offers at `now`: the one time a typed entry means, or nothing when it means
 * nothing; with the field empty, the default times, led by "Before it is due" when the email has
 * a deadline, and "Back to inbox" for conversations under Snoozed.
 */
function optionsFor(
  query: string,
  now: Date,
  dueOn: string | null,
  canReturn: boolean,
  mode: SnoozeMode,
): ReadonlyArray<SnoozeOption> {
  const defaultReason: SnoozeReason = mode === "noReply" ? { _tag: "noReply" } : { _tag: "time" };
  if (query.trim() !== "") {
    const typed = parseSnoozeTime(query, now);
    if (typed === null) return [];
    return [snoozeOption("typed", typedDayLabel(typed, now), typed, defaultReason, now)];
  }
  const options: Array<SnoozeOption> = snoozeChoices(now, mode === "noReply" ? null : dueOn).map(
    (choice) => {
      let reason: SnoozeReason;
      if (mode === "noReply") reason = { _tag: "noReply" };
      else if (choice.dueOn === null) reason = { _tag: "time" };
      else reason = { _tag: "beforeDue", dueOn: choice.dueOn };
      return snoozeOption(choice.id, choice.label, choice.wakeAt, reason, now);
    },
  );
  if (canReturn) {
    if (mode === "noReply") {
      options.push({
        id: "cancel-reminder",
        label: "Cancel reminder",
        time: null,
        choose: () => void cancelSnoozes(targetRows()),
      });
    } else {
      options.push({
        id: "back",
        label: "Back to inbox",
        time: null,
        choose: () => void returnToInbox(targetRows()),
      });
    }
  }
  return options;
}

/**
 * The clock in the reader's action row: a menu of times to snooze the open conversation, or the
 * picked ones, until, with a field that takes a typed time. H opens it too.
 */
export function SnoozeMenu({
  disabled,
  settling,
}: {
  readonly disabled: boolean;
  readonly settling: boolean;
}) {
  const menu = useAtomValue(snoozeMenuAtom);
  const detail = useAtomValue(openLatestDetailAtom);
  const resolved = useAtomValue(resolvedSelectionAtom);
  const openConversation = useAtomValue(openConversationAtom);
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const targets = targetRowsOf(resolved, openConversation);
  const mode = snoozeModeFor(targets, allMailboxes);
  const refused = mode === "none";
  const targetKey = targetKeyOf(targets);
  const open = menu.open && !disabled && !refused && targetKey === menu.targetKey;
  useEffect(() => {
    if (menu.open && targetKey !== menu.targetKey) setSnoozeMenuOpen(false);
  }, [menu.open, menu.targetKey, targetKey]);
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
      setQuery("");
      setHighlight(0);
    }
  }
  const openedAt = new Date(menu.openedAt);
  const onlyTarget = targets.length === 1 ? targets[0] : undefined;
  const deadlineIsTargets =
    onlyTarget !== undefined && detail?.summary.conversationId === onlyTarget.conversationId;
  const dueOn = deadlineIsTargets ? (detail.deadline?.dueOn ?? null) : null;
  const options =
    (open || mounted) && menu.openedAt !== 0
      ? optionsFor(query, openedAt, dueOn, areSnoozed(targets), mode)
      : [];
  const label = mode === "noReply" ? "Remind if no reply" : "Snooze";
  const active = Math.min(highlight, Math.max(0, options.length - 1));
  const activeId = options[active]?.id ?? null;

  useEffect(() => {
    if (!open || activeId === null || !keyboardNav.current) return;
    keyboardNav.current = false;
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-snooze-option="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  function setOpen(next: boolean) {
    setSnoozeMenuOpen(next);
  }

  function choose(option: SnoozeOption | undefined) {
    if (option === undefined || settling) return;
    setOpen(false);
    blurActiveElement();
    option.choose();
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) setMounted(false);
      }}
    >
      <Tooltip label={label}>
        <Popover.Trigger
          disabled={disabled || refused}
          aria-label={label}
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft"
          data-snooze-trigger=""
        >
          <ClockIcon {...ICON} />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={12}
          className="z-[130]"
        >
          <Popover.Popup
            className={cn(
              "app-no-drag w-[min(292px,calc(100vw-24px))] rounded-popover border border-popover-border bg-popover p-1 text-fg shadow-popover outline-none",
              !menu.instant &&
                "origin-(--transform-origin) transition-[opacity,scale] duration-150 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:duration-100 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none",
            )}
            finalFocus={false}
            data-snooze-menu=""
          >
            <input
              autoFocus
              value={query}
              maxLength={MAX_SNOOZE_INPUT}
              spellCheck={false}
              autoComplete="off"
              placeholder="Fri 3pm, 2 weeks, Jan 5"
              aria-label="Snooze until"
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
                  choose(options[active]);
                }
              }}
              data-snooze-field=""
            />
            {options.length === 0 ? null : (
              <div
                ref={listboxRef}
                role="listbox"
                aria-label="Snooze until"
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
                    onClick={() => choose(option)}
                    className={cn(
                      "flex h-option shrink-0 cursor-default items-center gap-3 rounded-clip px-3",
                      index === active && "bg-popover-chosen",
                    )}
                    data-snooze-option={option.id}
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
