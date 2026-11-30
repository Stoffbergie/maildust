import { useAtomValue } from "@effect/atom-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type * as React from "react";

import { APP_COMMANDS, COMPOSE_SHORTCUTS, type CommandGroup } from "~/commands";
import { setShortcutsOpen, shortcutsOpenAtom } from "~/state/ui";

import { Button } from "./ui/button";
import { Dialog, DialogPopup } from "./ui/dialog";
import { Keys } from "./ui/kbd";

const GROUPS: ReadonlyArray<CommandGroup> = ["Move around", "Conversations", "Write", "Go to", "App"];

function ShortcutRow({
  title,
  alternatives,
}: {
  readonly title: string;
  readonly alternatives: ReadonlyArray<ReadonlyArray<string>>;
}) {
  return (
    <div className="flex h-8 items-center justify-between gap-3 text-[14px]">
      <dt className="truncate">{title}</dt>
      <dd className="flex shrink-0 items-center gap-1.5">
        {alternatives.map((keys, index) => (
          <span key={keys.join("+")} className="flex items-center gap-1.5">
            {index > 0 ? <span className="text-[12.5px] text-muted-foreground">or</span> : null}
            <Keys keys={keys} />
          </span>
        ))}
      </dd>
    </div>
  );
}

function Group({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 font-medium text-[12.5px] text-muted-foreground">{title}</h3>
      <dl className="flex flex-col">{children}</dl>
    </section>
  );
}

/** Every shortcut in one place. */
export function ShortcutsDialog() {
  const open = useAtomValue(shortcutsOpenAtom);
  return (
    <Dialog open={open} onOpenChange={setShortcutsOpen}>
      <DialogPopup className="max-w-3xl" data-shortcuts="">
        <header className="flex h-12 shrink-0 items-center border-hairline border-b pr-2 pl-5">
          <DialogPrimitive.Title className="flex-1 font-semibold text-[15px]">
            Keyboard shortcuts
          </DialogPrimitive.Title>
          <DialogPrimitive.Close render={<Button variant="ghost" size="icon" aria-label="Close" />}>
            <XIcon />
          </DialogPrimitive.Close>
        </header>
        <div className="grid min-h-0 grid-cols-2 gap-x-10 gap-y-6 overflow-y-auto px-5 py-5">
          {GROUPS.map((group) => (
            <Group key={group} title={group}>
              {APP_COMMANDS.filter((command) => command.group === group).map((command) => (
                <ShortcutRow key={command.id} title={command.title} alternatives={command.shortcuts} />
              ))}
              {group === "Write" ? (
                <>
                  {COMPOSE_SHORTCUTS.map((shortcut) => (
                    <ShortcutRow key={shortcut.title} title={shortcut.title} alternatives={[shortcut.keys]} />
                  ))}
                  <ShortcutRow title="Type to reply" alternatives={[["⇧", "A–Z"]]} />
                </>
              ) : null}
            </Group>
          ))}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
