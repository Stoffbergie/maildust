import { useAtomValue } from "@effect/atom-react";
import { XIcon } from "lucide-react";
import type * as React from "react";

import { APP_COMMANDS, COMPOSE_SHORTCUTS, type CommandGroup } from "~/commands";
import { setShortcutsOpen, shortcutsOpenAtom } from "~/state/ui";

import { Dialog, DialogClose, DialogPopup, DialogTitle } from "./ui/dialog";
import { ICON } from "./ui/icons";
import { Keys } from "./ui/kbd";

const GROUPS: ReadonlyArray<CommandGroup> = [
  "Move around",
  "Conversations",
  "Write",
  "Go to",
  "App",
];

function ShortcutRow({
  title,
  alternatives,
}: {
  readonly title: string;
  readonly alternatives: ReadonlyArray<ReadonlyArray<string>>;
}) {
  return (
    <div className="flex h-8 items-center justify-between gap-3">
      <dt className="truncate text-fg-read">{title}</dt>
      <dd className="flex shrink-0 items-center gap-1.5">
        {alternatives.map((keys, index) => (
          <span key={keys.join("+")} className="flex items-center gap-1.5">
            {index > 0 ? <span className="text-label text-secondary">or</span> : null}
            <Keys keys={keys} />
          </span>
        ))}
      </dd>
    </div>
  );
}

function Group({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="pb-1 text-label text-secondary">{title}</h3>
      <dl className="flex flex-col">{children}</dl>
    </section>
  );
}

/**
 * Every shortcut in one place. It is the only place keys are drawn, and it opens only when asked
 * for from the command palette.
 */
export function ShortcutsDialog() {
  const open = useAtomValue(shortcutsOpenAtom);
  return (
    <Dialog open={open} onOpenChange={setShortcutsOpen}>
      <DialogPopup data-shortcuts="">
        <header className="flex h-field shrink-0 items-center border-b border-composer-divider pr-2 pl-5">
          <DialogTitle className="flex-1 font-medium text-fg">Keyboard shortcuts</DialogTitle>
          <DialogClose
            aria-label="Close"
            className="flex size-icon-button items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)]"
          >
            <XIcon {...ICON} />
          </DialogClose>
        </header>
        <div className="grid min-h-0 grid-cols-1 gap-x-10 gap-y-6 overflow-y-auto overscroll-contain px-5 py-5 sm:grid-cols-2">
          {GROUPS.map((group) => (
            <Group key={group} title={group}>
              {APP_COMMANDS.filter(
                (command) => command.group === group && command.keys.length > 0,
              ).map((command) => (
                <ShortcutRow key={command.id} title={command.title} alternatives={command.keys} />
              ))}
              {group === "Write" ? (
                <>
                  {COMPOSE_SHORTCUTS.map((shortcut) => (
                    <ShortcutRow
                      key={shortcut.title}
                      title={shortcut.title}
                      alternatives={[shortcut.keys]}
                    />
                  ))}
                  <ShortcutRow title="Start a reply by typing" alternatives={[["⇧", "A–Z"]]} />
                </>
              ) : null}
            </Group>
          ))}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
