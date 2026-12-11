import { useAtomValue } from "@effect/atom-react";
import { SearchIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { APP_COMMANDS, isCommandAvailable } from "~/commands";
import { mailboxName, orderedMailboxes } from "~/lib/mailboxOrder";
import { cn } from "~/lib/utils";
import { appUpdateAtom } from "~/state/appUpdates";
import { draftTitle, draftsAtom, reopenDraft } from "~/state/compose";
import { desktopSettingsAtom, refreshDesktopSettings } from "~/state/desktopSettings";
import { engineStatusAtom, visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import { blockedSendersAtom, refreshBlockedSenders, unblock } from "~/state/blocking";
import { accountNamesAtom, splitsAtom } from "~/state/places";
import { mailboxScopeKey } from "~/state/scopes";
import { actOnRows, selectScope, targetRows } from "~/state/selection";
import { openSnippetDialog, snippetPreview, snippetsAtom } from "~/state/snippets";
import { type PaletteMode, closePalette, paletteAtom } from "~/state/ui";

import {
  useActivityItems,
  useConnectItems,
  useConnectionItems,
  useConnectionsItems,
} from "./localConnectionItems";
import { useAppearanceItems, useThemeItems } from "./themePaletteItems";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";
import { ICON } from "./ui/icons";

interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly section: string;
  /** Shown only once something is typed, so the first screen stays short. */
  readonly onlyWhenSearching?: boolean;
  readonly run: () => void;
}

function matches(item: PaletteItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return item.onlyWhenSearching !== true;
  const haystack = `${item.title} ${item.detail ?? ""} ${item.section}`.toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

function useMoveItems(): ReadonlyArray<PaletteItem> {
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const names = useAtomValue(accountNamesAtom);
  const aimedRows = useAtomValue(paletteAtom).rows ?? undefined;
  const accountIds = new Set((aimedRows ?? targetRows()).map((row) => row.latest.accountId));
  return everyAccount
    .filter((account) => accountIds.has(account.id))
    .flatMap((account) =>
      orderedMailboxes(allMailboxes, account.id).map((mailbox) => ({
        id: `move:${mailbox.id}`,
        title: mailboxName(mailbox),
        detail: names.get(account.id) ?? account.name,
        section: "Move to",
        run: () => actOnRows({ _tag: "move", mailboxId: mailbox.id }, aimedRows),
      })),
    );
}

function useBlockedItems(): ReadonlyArray<PaletteItem> {
  const senders = useAtomValue(blockedSendersAtom);
  useEffect(() => {
    void refreshBlockedSenders();
  }, []);
  return senders.map((sender) => ({
    id: `blocked:${sender.address}`,
    title: sender.address,
    section: "Choose one to unblock",
    run: () => void unblock(sender),
  }));
}

function useSnippetItems(): ReadonlyArray<PaletteItem> {
  const snippets = useAtomValue(snippetsAtom);
  const items: Array<PaletteItem> = [
    {
      id: "snippet:new",
      title: "New snippet…",
      section: "Snippets",
      run: () => openSnippetDialog(),
    },
  ];
  for (const snippet of snippets) {
    items.push({
      id: `snippet:${snippet.id}`,
      title: snippet.title,
      detail: snippetPreview(snippet.body),
      section: "Saved snippets",
      run: () => openSnippetDialog({ editing: snippet }),
    });
  }
  return items;
}

const PALETTE_WORDS: Record<
  PaletteMode,
  { readonly label: string; readonly placeholder: string; readonly empty: string }
> = {
  commands: {
    label: "Find a command or mailbox",
    placeholder: "Find a command, place or mailbox",
    empty: "Nothing to show.",
  },
  move: { label: "Move to mailbox", placeholder: "Move to…", empty: "No mailbox to move to." },
  blocked: {
    label: "Blocked senders",
    placeholder: "Unblock a sender…",
    empty: "No one is blocked.",
  },
  snippets: {
    label: "Snippets",
    placeholder: "Find or create a snippet…",
    empty: "No snippets yet.",
  },
  theme: { label: "Change theme", placeholder: "Change theme…", empty: "No themes." },
  appearance: {
    label: "Change appearance",
    placeholder: "Change appearance…",
    empty: "Nothing to show.",
  },
  connect: {
    label: "Name the agent",
    placeholder: "Name the agent, like Claude Code",
    empty: "Type a name for the agent, like Claude Code.",
  },
  connections: {
    label: "Agent connections",
    placeholder: "Change a connection…",
    empty: "No agent is connected.",
  },
  connection: {
    label: "Change connection",
    placeholder: "Change what it may do…",
    empty: "That connection is gone.",
  },
  activity: { label: "Agent activity", placeholder: "Find a call…", empty: "No calls yet." },
};

function useCommandItems(): ReadonlyArray<PaletteItem> {
  "use no memo";
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const splits = useAtomValue(splitsAtom);
  const drafts = useAtomValue(draftsAtom);
  useAtomValue(desktopSettingsAtom);
  useAtomValue(appUpdateAtom);
  useAtomValue(engineStatusAtom);
  useEffect(() => refreshDesktopSettings(), []);
  const names = useAtomValue(accountNamesAtom);
  const goCommands = APP_COMMANDS.filter((command) => command.group === "Go to");
  const otherCommands = APP_COMMANDS.filter(
    (command) =>
      command.group !== "Go to" && command.keyboardOnly !== true && isCommandAvailable(command),
  );
  const items: Array<PaletteItem> = goCommands.map((command) => ({
    id: command.id,
    title: command.title,
    section: "Go to",
    run: command.run,
  }));
  for (const split of splits.slice(1)) {
    items.push({
      id: `split:${split.scopeKey}`,
      title: split.label,
      detail: "account",
      section: "Go to",
      onlyWhenSearching: true,
      run: () => selectScope(split.scopeKey),
    });
  }
  for (const command of otherCommands) {
    const state = command.state?.() ?? null;
    items.push({
      id: command.id,
      title: command.title,
      ...(state === null ? {} : { detail: state }),
      section: command.group,
      run: command.run,
    });
  }
  for (const draft of drafts) {
    items.push({
      id: `draft:${draft.id}`,
      title: draftTitle(draft),
      detail: "draft",
      section: "Unsent drafts",
      run: () => reopenDraft(draft.id),
    });
  }
  for (const account of everyAccount) {
    for (const mailbox of orderedMailboxes(allMailboxes, account.id)) {
      items.push({
        id: `mailbox:${mailbox.id}`,
        title: mailboxName(mailbox),
        detail: names.get(account.id) ?? account.name,
        section: "Mailboxes",
        onlyWhenSearching: true,
        run: () => selectScope(mailboxScopeKey(mailbox.id)),
      });
    }
  }
  return items;
}

function hasOverflowBelow(el: HTMLElement): boolean {
  return el.scrollTop + el.clientHeight < el.scrollHeight - 2;
}

function PaletteBody({ mode }: { readonly mode: PaletteMode }) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const listboxRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);
  const commandItems = useCommandItems();
  const moveItems = useMoveItems();
  const blockedItems = useBlockedItems();
  const snippetItems = useSnippetItems();
  const themeItems = useThemeItems();
  const appearanceItems = useAppearanceItems();
  const connectItems = useConnectItems(query);
  const connectionsItems = useConnectionsItems();
  const connectionItems = useConnectionItems();
  const activityItems = useActivityItems();
  const words = PALETTE_WORDS[mode];
  let items = commandItems;
  if (mode === "move") items = moveItems;
  if (mode === "blocked") items = blockedItems;
  if (mode === "snippets") items = snippetItems;
  if (mode === "theme") items = themeItems;
  if (mode === "appearance") items = appearanceItems;
  if (mode === "connect") items = connectItems;
  if (mode === "connections") items = connectionsItems;
  if (mode === "connection") items = connectionItems;
  if (mode === "activity") items = activityItems;
  const shown = items.filter((item) => matches(item, query));
  const active = Math.min(highlight, Math.max(0, shown.length - 1));
  const activeId = shown[active]?.id ?? null;

  useLayoutEffect(() => {
    const el = listboxRef.current;
    if (el === null || shown.length === 0) {
      setHasMoreBelow(false);
      return;
    }
    setHasMoreBelow(hasOverflowBelow(el));
  }, [shown.length]);

  useEffect(() => {
    if (activeId === null || !keyboardNav.current) return;
    keyboardNav.current = false;
    if (active === 0) {
      if (listboxRef.current !== null) listboxRef.current.scrollTop = 0;
      return;
    }
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-palette-item="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, activeId]);

  function choose(item: PaletteItem | undefined) {
    if (item === undefined) return;
    closePalette();
    item.run();
  }

  return (
    <div className="flex min-h-0 flex-col" data-palette={mode}>
      <div className="flex h-field shrink-0 items-center gap-3 border-b border-composer-divider px-5">
        <SearchIcon {...ICON} className="shrink-0 text-icon" aria-hidden="true" />
        <input
          autoFocus
          value={query}
          aria-label={words.label}
          placeholder={words.placeholder}
          onChange={(event) => {
            keyboardNav.current = true;
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              keyboardNav.current = true;
              setHighlight(Math.min(shown.length - 1, active + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              keyboardNav.current = true;
              setHighlight(Math.max(0, active - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) choose(shown[active]);
            }
          }}
          className="h-full min-w-0 flex-1 select-text bg-transparent text-fg outline-none placeholder:text-secondary"
        />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={listboxRef}
          onScroll={(event) => {
            setHasMoreBelow(hasOverflowBelow(event.currentTarget));
          }}
          className="min-h-0 flex-1 scroll-pb-6 overflow-y-auto overscroll-contain p-1.5 [scrollbar-gutter:stable]"
          role="listbox"
        >
          {shown.length === 0 ? (
            <p className="flex h-option items-center px-4 text-secondary">
              <span className="min-w-0 truncate">
                {query.trim() === "" ? words.empty : `Nothing matches “${query}”.`}
              </span>
            </p>
          ) : null}
          {shown.map((item, index) => {
            const previous = shown[index - 1];
            const showSection = previous === undefined || previous.section !== item.section;
            return (
              <div key={item.id}>
                {showSection ? (
                  <div
                    className={cn(
                      "px-4 pb-1 text-label text-secondary",
                      index === 0 ? "pt-2" : "pt-3.5",
                    )}
                  >
                    {item.section}
                  </div>
                ) : null}
                <div
                  role="option"
                  aria-selected={index === active}
                  data-palette-item={item.id}
                  onPointerMove={() => {
                    keyboardNav.current = false;
                    if (index !== active) setHighlight(index);
                  }}
                  onClick={() => choose(item)}
                  className={cn(
                    "flex h-option items-center gap-2 rounded-row px-4",
                    index === active && "bg-popover-chosen",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-fg">{item.title}</span>
                  {item.detail === undefined ? null : (
                    <span className="max-w-[45%] shrink-0 truncate text-icon">{item.detail}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-composer to-transparent transition-opacity duration-150",
            hasMoreBelow ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
    </div>
  );
}

const PALETTE_TITLES: Record<PaletteMode, string> = {
  commands: "Command palette",
  move: "Move to",
  blocked: "Blocked senders",
  snippets: "Snippets",
  theme: "Change theme",
  appearance: "Change appearance",
  connect: "Connect an agent",
  connections: "Agent connections",
  connection: "Change connection",
  activity: "Agent activity",
};

/** Everything the app can do, and every place and mailbox, found by typing. */
export function CommandPalette() {
  const palette = useAtomValue(paletteAtom);
  return (
    <Dialog
      open={palette.open}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
    >
      <DialogPopup
        instant
        className="max-h-[min(30rem,72vh)] w-[min(560px,calc(100vw-32px))]"
        data-palette-dialog=""
      >
        <DialogTitle className="sr-only">{PALETTE_TITLES[palette.mode]}</DialogTitle>
        {palette.open ? <PaletteBody key={palette.mode} mode={palette.mode} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
