import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";

import { cn, formatCount } from "~/lib/utils";
import { type ComposeDraft, draftTitle, draftsAtom, reopenDraft } from "~/state/compose";
import { visibleMailboxesAtom } from "~/state/mail";
import { scopeCounts } from "~/state/mailData";
import { GO_KEYS, NAV_PLACES, goToPlace } from "~/state/places";
import { PLACE_NAMES, type PlaceKind, currentScopeAtom, locationOf } from "~/state/scopes";
import { closeNavPanel, navPanelAtom, openNavPanel } from "~/state/ui";

import { Keys } from "./ui/kbd";

const EDGE_DWELL_MILLIS = 140;
const PLACE_KEYS = Object.fromEntries(
  Object.entries(GO_KEYS).map(([key, place]) => [place, key.toUpperCase()]),
) as Record<PlaceKind, string>;

interface PanelItem {
  readonly id: string;
  readonly label: string;
  readonly detail: string | null;
  readonly keys: ReadonlyArray<string> | null;
  readonly current: boolean;
  readonly run: () => void;
}

function outboxDetail(draft: ComposeDraft): string {
  switch (draft.status._tag) {
    case "scheduled":
      return "Sending soon";
    case "submitting":
    case "sending":
      return "Sending";
    case "sent":
      return "Sent";
    case "failed":
      return "Not sent";
    case "uncertain":
      return "May have been sent";
    case "editing":
      return "Draft";
  }
}

function usePanelItems(): { readonly places: ReadonlyArray<PanelItem>; readonly outbox: ReadonlyArray<PanelItem> } {
  const scopeKey = useAtomValue(currentScopeAtom);
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const counts = useAtomValue(scopeCounts.atom).value;
  const drafts = useAtomValue(draftsAtom);
  const location = locationOf(scopeKey);
  const inboxUnread = allMailboxes
    .filter((mailbox) => mailbox.role === "inbox")
    .reduce((total, mailbox) => total + mailbox.unreadCount, 0);
  const places = NAV_PLACES.map((place) => {
    let detail: string | null = null;
    if (place === "inbox" && inboxUnread > 0) detail = formatCount(inboxUnread);
    if (place === "flagged" && counts !== null && counts.flagged > 0) {
      detail = formatCount(counts.flagged);
    }
    return {
      id: `place:${place}`,
      label: PLACE_NAMES[place],
      detail,
      keys: ["G", PLACE_KEYS[place]],
      current: location._tag === "place" && location.place === place,
      run: () => goToPlace(place),
    };
  });
  const outbox = drafts.map((draft) => ({
    id: `draft:${draft.id}`,
    label: draftTitle(draft),
    detail: outboxDetail(draft),
    keys: null,
    current: false,
    run: () => reopenDraft(draft.id),
  }));
  return { places, outbox };
}

function PanelRow({
  item,
  active,
  onHover,
  onChoose,
}: {
  readonly item: PanelItem;
  readonly active: boolean;
  readonly onHover: () => void;
  readonly onChoose: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      aria-current={item.current ? "page" : undefined}
      tabIndex={-1}
      onPointerMove={onHover}
      onClick={onChoose}
      className={cn(
        "flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-[14px] outline-none",
        active && "bg-accent-tint",
        item.current && "font-semibold",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.detail === null ? null : (
        <span className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums">{item.detail}</span>
      )}
      {item.keys === null ? null : <Keys keys={item.keys} className="opacity-80" />}
    </button>
  );
}

function PanelSection({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="mt-5 first:mt-0" aria-label={title}>
      <h2 className="px-3 pb-1.5 font-medium text-[12.5px] text-muted-foreground">{title}</h2>
      <div className="flex flex-col gap-px">{children}</div>
    </section>
  );
}

/**
 * The places panel. It slides in from the left on M or when the pointer rests on the window's
 * left edge, and is never on screen otherwise.
 */
export function NavPanel() {
  const state = useAtomValue(navPanelAtom);
  const open = state !== "closed";
  const { places, outbox } = usePanelItems();
  const items = [...places, ...outbox];
  const [highlight, setHighlight] = useState(0);
  const active = Math.min(highlight, items.length - 1);
  const panel = useRef<HTMLDivElement>(null);
  const edgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (open) panel.current?.focus();
  }, [open]);

  function choose(item: PanelItem | undefined) {
    if (item === undefined) return;
    closeNavPanel();
    item.run();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const key = event.key.toLowerCase();
    if (event.key === "Escape" || key === "m") {
      event.preventDefault();
      closeNavPanel();
      return;
    }
    if (event.key === "ArrowDown" || key === "j") {
      event.preventDefault();
      setHighlight(Math.min(items.length - 1, active + 1));
      return;
    }
    if (event.key === "ArrowUp" || key === "k") {
      event.preventDefault();
      setHighlight(Math.max(0, active - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(items[active]);
      return;
    }
    const place = GO_KEYS[key];
    if (place !== undefined) {
      event.preventDefault();
      choose(places.find((item) => item.id === `place:${place}`));
    }
  }

  return (
    <>
      <div
        aria-hidden="true"
        className="app-no-drag fixed top-[var(--titlebar-height)] bottom-0 left-0 z-40 w-2"
        onPointerEnter={() => {
          clearTimeout(edgeTimer.current);
          edgeTimer.current = setTimeout(() => openNavPanel("edge"), EDGE_DWELL_MILLIS);
        }}
        onPointerLeave={() => clearTimeout(edgeTimer.current)}
      />
      <div
        aria-hidden="true"
        onPointerDown={closeNavPanel}
        className={cn(
          "fixed inset-0 z-40 transition-opacity duration-100",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      />
      <div
        ref={panel}
        role="listbox"
        aria-label="Places"
        tabIndex={-1}
        inert={!open}
        onKeyDown={onKeyDown}
        onPointerLeave={() => {
          if (state === "edge") closeNavPanel();
        }}
        className={cn(
          "app-no-drag fixed top-0 bottom-0 left-0 z-50 flex w-72 flex-col border-hairline border-r bg-surface px-3 pt-[calc(var(--titlebar-height)+8px)] pb-4 outline-none transition-[translate,box-shadow] duration-100 ease-out-quick",
          open ? "translate-x-0 shadow-[8px_0_32px_-16px_rgb(0_0_0/30%)]" : "-translate-x-full shadow-none",
        )}
        data-nav-panel={open ? "open" : "closed"}
      >
        <PanelSection title="Places">
          {places.map((item, index) => (
            <PanelRow
              key={item.id}
              item={item}
              active={index === active}
              onHover={() => setHighlight(index)}
              onChoose={() => choose(item)}
            />
          ))}
        </PanelSection>
        {outbox.length === 0 ? null : (
          <PanelSection title="Outbox">
            {outbox.map((item, index) => (
              <PanelRow
                key={item.id}
                item={item}
                active={places.length + index === active}
                onHover={() => setHighlight(places.length + index)}
                onChoose={() => choose(item)}
              />
            ))}
          </PanelSection>
        )}
        <p className="mt-auto px-3 text-[12.5px] text-muted-foreground leading-relaxed">
          Every other mailbox is in <Keys keys={["⌘", "K"]} className="mx-0.5 align-middle" />.
        </p>
      </div>
    </>
  );
}
