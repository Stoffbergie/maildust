import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type * as React from "react";

import { formatLongDate } from "~/lib/utils";

import { TooltipBubble } from "./ui/tooltip";

const exactTimeTooltip = TooltipPrimitive.createHandle<string>();

/** The one tooltip every exact time shares, so a long list mounts no tooltip per row. */
export function ExactTimeTooltip() {
  return (
    <TooltipPrimitive.Root handle={exactTimeTooltip}>
      {({ payload }) => (
        <TooltipBubble side="bottom">
          {payload === undefined ? null : formatLongDate(payload)}
        </TooltipBubble>
      )}
    </TooltipPrimitive.Root>
  );
}

/** A short or relative time that shows the exact date and time when hovered. */
export function ExactTime({
  iso,
  className,
  children,
}: {
  readonly iso: string;
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <TooltipPrimitive.Trigger
      handle={exactTimeTooltip}
      payload={iso}
      render={
        <time dateTime={iso} className={className}>
          {children}
        </time>
      }
    />
  );
}
