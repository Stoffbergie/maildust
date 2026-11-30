import { useAtomValue } from "@effect/atom-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { APP_COMMANDS, type CommandContext, appliesIn, hasConversationTarget } from "~/commands";
import { shortAccountNames } from "~/lib/accountNames";
import { mailboxName, orderedMailboxes } from "~/lib/mailboxOrder";
import { cn } from "~/lib/utils";
import { draftTitle, draftsAtom, reopenDraft } from "~/state/compose";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import { splitsAtom } from "~/state/places";
import { mailboxScopeKey } from "~/state/scopes";
import { actOnRows, readingAtom, selectScope, targetRows } from "~/state/selection";
import { closePalette, paletteAtom } from "~/state/ui";

import { Dialog, DialogPopup } from "./ui/dialog";
import { Keys } from "./ui/kbd";

interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly section: string;
  readonly keys?: ReadonlyArray<string>;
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
  const names = shortAccountNames(everyAccount);
  const accountIds = new Set(targetRows().map((row) => row.latest.accountId));
  return everyAccount
    .filter((account) => accountIds.has(account.id))
    .flatMap((account) =>
      orderedMailboxes(allMailboxes, account.id).map((mailbox) => ({
        id: `move:${mailbox.id}`,
        title: mailboxName(mailbox),
        detail: names.get(account.id) ?? account.name,
        section: "Move to",
        run: () => actOnRows({ _tag: "move", mailboxId: mailbox.id }),
      })),
    );
}

function useCommandItems(): ReadonlyArray<PaletteItem> {
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const splits = useAtomValue(splitsAtom);
  const drafts = useAtomValue(draftsAtom);
  const context: CommandContext = useAtomValue(readingAtom) === null ? "list" : "reading";
  const names = shortAccountNames(everyAccount);
  const hasTarget = hasConversationTarget();
  const goCommands = APP_COMMANDS.filter((command) => command.group === "Go to");
  const otherCommands = APP_COMMANDS.filter(
    (command) =>
      command.group !== "Go to" &&
      command.id !== "palette" &&
      appliesIn(command, context) &&
      (command.needsConversation !== true || hasTarget),
  );
  const items: Array<PaletteItem> = goCommands.map((command) => ({
    id: command.id,
    title: command.title.replace(/^Go to /, ""),
    section: "Go to",
    ...(command.shortcuts[0] === undefined ? {} : { keys: command.shortcuts[0] }),
    run: command.run,
  }));
  for (const split of splits.slice(1)) {
    items.push({
      id: `split:${split.scopeKey}`,
      title: split.label,
      detail: "split",
      section: "Go to",
      onlyWhenSearching: true,
      run: () => selectScope(split.scopeKey),
    });
  }
  for (const command of otherCommands) {
    items.push({
      id: command.id,
      title: command.title,
      section: command.group,
      ...(command.shortcuts[0] === undefined ? {} : { keys: command.shortcuts[0] }),
      run: command.run,
    });
  }
  for (const draft of drafts) {
    items.push({
      id: `draft:${draft.id}`,
      title: draftTitle(draft),
      detail: "draft",
      section: "Outbox",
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

function PaletteBody({ mode }: { readonly mode: "commands" | "move" }) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const commandItems = useCommandItems();
  const moveItems = useMoveItems();
  const shown = (mode === "move" ? moveItems : commandItems).filter((item) => matches(item, query));
  const active = Math.min(highlight, Math.max(0, shown.length - 1));

  function choose(item: PaletteItem | undefined) {
    if (item === undefined) return;
    closePalette();
    item.run();
  }

  return (
    <div className="flex min-h-0 flex-col" data-palette={mode}>
      <div className="flex h-12 shrink-0 items-center gap-3 border-hairline border-b px-4">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          aria-label={mode === "move" ? "Move to mailbox" : "Find a command or mailbox"}
          placeholder={mode === "move" ? "Move to…" : "Find a command, place or mailbox"}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlight(Math.min(shown.length - 1, active + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight(Math.max(0, active - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              choose(shown[active]);
            }
          }}
          className="h-full min-w-0 flex-1 select-text bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" role="listbox">
        {shown.length === 0 ? (
          <p className="px-3 py-6 text-[14px] text-muted-foreground">Nothing matches “{query}”.</p>
        ) : null}
        {shown.map((item, index) => {
          const previous = shown[index - 1];
          const showSection = previous === undefined || previous.section !== item.section;
          return (
            <div key={item.id}>
              {showSection ? (
                <div className="px-3 pt-3 pb-1 font-medium text-[12.5px] text-muted-foreground first:pt-1.5">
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
                  "flex h-9 items-center gap-3 rounded-lg px-3 text-[14px]",
                  index === active && "bg-accent-tint",
                )}
              >
                <span className="min-w-0 truncate">{item.title}</span>
                {item.detail === undefined ? null : (
                  <span className="min-w-0 truncate text-[13px] text-muted-foreground">{item.detail}</span>
                )}
                <span className="flex-1" />
                {item.keys === undefined ? null : <Keys keys={item.keys} />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Everything the app can do, with each shortcut beside it, found by typing. */
export function CommandPalette() {
  const palette = useAtomValue(paletteAtom);
  return (
    <Dialog
      open={palette.open}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
    >
      <DialogPopup className="top-[14vh] max-h-[min(30rem,72vh)] max-w-[560px] translate-y-0">
        {palette.open ? <PaletteBody key={palette.mode} mode={palette.mode} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
