import type * as React from "react";

import { cn } from "~/lib/utils";

/** One key, drawn as a small quiet keycap. */
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      className={cn(
        "pointer-events-none inline-flex h-[19px] min-w-[19px] select-none items-center justify-center rounded-[5px] border border-hairline bg-key px-1 font-medium font-sans text-[12px] text-muted-foreground leading-none",
        className,
      )}
      data-slot="kbd"
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("inline-flex items-center gap-0.5", className)}
      data-slot="kbd-group"
      {...props}
    />
  );
}

/** A shortcut: its keys pressed together, as keycaps. */
function Keys({ keys, className }: { readonly keys: ReadonlyArray<string>; readonly className?: string }) {
  return (
    <KbdGroup className={className}>
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </KbdGroup>
  );
}

export { Kbd, KbdGroup, Keys };
