import { useAtomValue } from "@effect/atom-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";

import { APP_COMMANDS, type CommandGroup } from "~/commands";
import { setShortcutsOpen, shortcutsOpenAtom } from "~/state/ui";

import { Button } from "./ui/button";
import { Dialog, DialogPopup } from "./ui/dialog";
import { Kbd, KbdGroup } from "./ui/kbd";

const GROUPS: ReadonlyArray<CommandGroup> = ["Navigation", "Messages", "Compose", "App"];

export function ShortcutsDialog() {
  const open = useAtomValue(shortcutsOpenAtom);
  return (
    <Dialog open={open} onOpenChange={setShortcutsOpen}>
      <DialogPopup className="max-w-2xl" data-shortcuts="">
        <header className="flex h-12 shrink-0 items-center border-border border-b pr-2 pl-5">
          <DialogPrimitive.Title className="flex-1 font-semibold text-[14px]">
            Keyboard shortcuts
          </DialogPrimitive.Title>
          <DialogPrimitive.Close render={<Button variant="ghost" size="icon" aria-label="Close" />}>
            <XIcon />
          </DialogPrimitive.Close>
        </header>
        <div className="grid min-h-0 grid-cols-2 gap-x-8 gap-y-5 overflow-y-auto px-5 py-4">
          {GROUPS.map((group) => (
            <section key={group}>
              <h3 className="mb-1.5 font-semibold text-2xs text-muted-foreground">{group}</h3>
              <dl className="flex flex-col">
                {APP_COMMANDS.filter((command) => command.group === group).map((command) => (
                  <div
                    key={command.id}
                    className="flex h-7 items-center justify-between gap-3 text-[13px]"
                  >
                    <dt className="truncate">{command.title}</dt>
                    <dd className="flex shrink-0 items-center gap-1.5">
                      {command.shortcuts.map((keys, index) => (
                        <span key={keys.join("+")} className="flex items-center gap-1.5">
                          {index > 0 ? (
                            <span className="text-2xs text-faint-foreground">or</span>
                          ) : null}
                          <KbdGroup>
                            {keys.map((key) => (
                              <Kbd key={key}>{key}</Kbd>
                            ))}
                          </KbdGroup>
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
