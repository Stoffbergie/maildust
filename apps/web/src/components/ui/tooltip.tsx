import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type * as React from "react";

import { cn } from "~/lib/utils";

const TooltipProvider = TooltipPrimitive.Provider;

function TooltipPopup({
  className,
  side = "bottom",
  children,
  ...props
}: TooltipPrimitive.Popup.Props & { side?: TooltipPrimitive.Positioner.Props["side"] }) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={6} className="z-[140]">
        <TooltipPrimitive.Popup
          className={cn(
            "flex items-center gap-2 rounded-md border border-hairline bg-surface px-2 py-1 text-foreground text-[13px] shadow-md transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:shadow-black/40",
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

/** A trigger with a short label, and the shortcut that does the same thing. */
function Tooltip({
  label,
  shortcut,
  side,
  children,
}: {
  readonly label: React.ReactNode;
  readonly shortcut?: React.ReactNode;
  readonly side?: TooltipPrimitive.Positioner.Props["side"];
  readonly children: React.ReactElement;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger render={children} />
      <TooltipPopup side={side}>
        <span>{label}</span>
        {shortcut === undefined ? null : shortcut}
      </TooltipPopup>
    </TooltipPrimitive.Root>
  );
}

export { Tooltip, TooltipProvider };
