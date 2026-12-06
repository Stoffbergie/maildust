import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type * as React from "react";

const TooltipProvider = TooltipPrimitive.Provider;

type TooltipSide = TooltipPrimitive.Positioner.Props["side"];

/** The small label box a tooltip shows beside its trigger. */
function TooltipBubble({
  side,
  children,
}: {
  readonly side: TooltipSide;
  readonly children: React.ReactNode;
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner side={side} sideOffset={6} className="z-[140]">
        <TooltipPrimitive.Popup className="rounded-button border border-popover-border bg-popover px-2 py-1 text-label text-fg shadow-popover transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0">
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

/** A trigger with a short label naming what it does. */
function Tooltip({
  label,
  side = "bottom",
  children,
}: {
  readonly label: React.ReactNode;
  readonly side?: TooltipSide;
  readonly children: React.ReactElement;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger render={children} />
      <TooltipBubble side={side}>{label}</TooltipBubble>
    </TooltipPrimitive.Root>
  );
}

export { Tooltip, TooltipBubble, TooltipProvider };
