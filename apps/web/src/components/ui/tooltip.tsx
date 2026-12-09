import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type * as React from "react";

const TooltipProvider = TooltipPrimitive.Provider;

/** A trigger with a short label naming what it does. */
function Tooltip({
  label,
  side = "bottom",
  children,
}: {
  readonly label: React.ReactNode;
  readonly side?: TooltipPrimitive.Positioner.Props["side"];
  readonly children: React.ReactElement;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger render={children} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side={side} sideOffset={6} className="z-[140]">
          <TooltipPrimitive.Popup className="pointer-events-none origin-(--transform-origin) rounded-button border border-popover-border bg-popover px-2 py-1 text-label text-fg shadow-popover transition-[opacity,scale] duration-125 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-instant:transition-none">
            {label}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export { Tooltip, TooltipProvider };
