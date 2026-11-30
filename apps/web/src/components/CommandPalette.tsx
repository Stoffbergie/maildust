import { useAtomValue } from "@effect/atom-react";
import {
  CornerDownLeftIcon,
  FolderIcon,
  InboxIcon,
  SearchIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { useState } from "react";

import { APP_COMMANDS, hasMessageTarget } from "~/commands";
import { mailboxName, orderedMailboxes } from "~/lib/mailboxOrder";
import { cn } from "~/lib/utils";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import { FLAGGED_KEY, UNIFIED_INBOX_KEY, UNREAD_KEY, mailboxScopeKey } from "~/state/scopes";
import { actOnSelection, selectScope, selectedMessages } from "~/state/selection";
import { closePalette, paletteAtom } from "~/state/ui";

import { Dialog, DialogPopup } from "./ui/dialog";
import { Kbd, KbdGroup } from "./ui/kbd";

interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly section: string;
  readonly keys?: ReadonlyArray<string>;
  readonly icon: "command" | "mailbox" | "inbox";
  readonly run: () => void;
}

const PALETTE_ICONS = {
  command: TerminalSquareIcon,
  inbox: InboxIcon,
  mailbox: FolderIcon,
} as const;

function matches(item: PaletteItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystack = `${item.title} ${item.detail ?? ""} ${item.section}`.toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

function usePaletteItems(mode: "commands" | "move"): ReadonlyArray<PaletteItem> {
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const allAccounts = useAtomValue(accounts.atom).value ?? [];
  if (mode === "move") {
    const targets = selectedMessages();
    const accountIds = new Set(targets.map((target) => target.accountId));
    return allAccounts
      .filter((account) => accountIds.has(account.id))
      .flatMap((account) =>
        orderedMailboxes(allMailboxes, account.id).map((mailbox) => ({
          id: `move:${mailbox.id}`,
          title: mailboxName(mailbox),
          detail: account.name,
          section: "Move to",
          icon: "mailbox" as const,
          run: () => actOnSelection({ _tag: "move", mailboxId: mailbox.id }),
        })),
      );
  }
  const messageTarget = hasMessageTarget();
  const commandItems: Array<PaletteItem> = APP_COMMANDS.filter(
    (command) =>
      command.id !== "send" && command.id !== "palette" && (!command.needsMessage || messageTarget),
  ).map((command) => ({
    id: command.id,
    title: command.title,
    section: command.group,
    ...(command.shortcuts[0] === undefined ? {} : { keys: command.shortcuts[0] }),
    icon: "command" as const,
    run: command.run,
  }));
  const goItems: Array<PaletteItem> = [
    {
      id: "go:inbox",
      title: "All Inboxes",
      section: "Go to",
      icon: "inbox",
      run: () => selectScope(UNIFIED_INBOX_KEY),
    },
    {
      id: "go:flagged",
      title: "Flagged",
      section: "Go to",
      icon: "inbox",
      run: () => selectScope(FLAGGED_KEY),
    },
    {
      id: "go:unread",
      title: "Unread",
      section: "Go to",
      icon: "inbox",
      run: () => selectScope(UNREAD_KEY),
    },
  ];
  for (const account of allAccounts) {
    for (const mailbox of orderedMailboxes(allMailboxes, account.id)) {
      goItems.push({
        id: `go:${mailbox.id}`,
        title: mailboxName(mailbox),
        detail: account.name,
        section: "Go to",
        icon: "mailbox",
        run: () => selectScope(mailboxScopeKey(mailbox.id)),
      });
    }
  }
  return [...commandItems, ...goItems];
}

function PaletteBody({ mode }: { readonly mode: "commands" | "move" }) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const items = usePaletteItems(mode).filter((item) => matches(item, query));
  const active = Math.min(highlight, Math.max(0, items.length - 1));

  function choose(item: PaletteItem | undefined) {
    if (item === undefined) return;
    closePalette();
    item.run();
  }

  return (
    <div className="flex min-h-0 flex-col" data-palette={mode}>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-border border-b px-4">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          aria-label={mode === "move" ? "Move to mailbox" : "Search commands"}
          placeholder={mode === "move" ? "Move to mailbox…" : "Type a command or mailbox…"}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlight(Math.min(items.length - 1, active + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight(Math.max(0, active - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              choose(items[active]);
            }
          }}
          className="h-full min-w-0 flex-1 select-text bg-transparent text-[14px] outline-none placeholder:text-faint-foreground"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" role="listbox">
        {items.length === 0 ? (
          <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">
            Nothing matches.
          </p>
        ) : null}
        {items.map((item, index) => {
          const previous = items[index - 1];
          const showSection = previous === undefined || previous.section !== item.section;
          const Icon = PALETTE_ICONS[item.icon];
          return (
            <div key={item.id}>
              {showSection ? (
                <div className="px-2.5 pt-2 pb-1 font-medium text-2xs text-muted-foreground">
                  {item.section}
                </div>
              ) : null}
              <div
                role="option"
                aria-selected={index === active}
                data-palette-item={item.id}
                onPointerMove={() => {
                  if (index !== active) setHighlight(index);
                }}
                onClick={() => choose(item)}
                className={cn(
                  "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px]",
                  index === active && "bg-primary text-primary-foreground",
                )}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    index === active ? "text-primary-foreground/85" : "text-muted-foreground",
                  )}
                />
                <span className="min-w-0 truncate">{item.title}</span>
                {item.detail === undefined ? null : (
                  <span
                    className={cn(
                      "truncate text-xs",
                      index === active ? "text-primary-foreground/75" : "text-muted-foreground",
                    )}
                  >
                    {item.detail}
                  </span>
                )}
                <span className="flex-1" />
                {item.keys === undefined ? null : (
                  <KbdGroup>
                    {item.keys.map((key) => (
                      <Kbd
                        key={key}
                        className={
                          index === active ? "bg-white/20 text-primary-foreground" : undefined
                        }
                      >
                        {key}
                      </Kbd>
                    ))}
                  </KbdGroup>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-3 border-border border-t px-4 text-2xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> to move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>
            <CornerDownLeftIcon className="size-2.5" />
          </Kbd>
          to choose
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Esc</Kbd> to close
        </span>
      </footer>
    </div>
  );
}

export function CommandPalette() {
  const palette = useAtomValue(paletteAtom);
  return (
    <Dialog
      open={palette.open}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
    >
      <DialogPopup className="top-[18vh] max-h-[min(26rem,70vh)] max-w-xl translate-y-0">
        {palette.open ? <PaletteBody key={palette.mode} mode={palette.mode} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
