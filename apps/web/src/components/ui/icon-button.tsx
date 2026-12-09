import type * as React from "react";

import { cn } from "~/lib/utils";

import { Tooltip } from "./tooltip";

/**
 * A square button holding one icon. `primary` draws the glyph in the text colour, for the main
 * action of a group; `active` fills it, for a format that is on.
 */
export function IconButton({
  label,
  size = "default",
  primary = false,
  active = false,
  tooltipSide = "bottom",
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"button">, "aria-label"> & {
  readonly label: string;
  readonly size?: "default" | "header";
  readonly primary?: boolean;
  readonly active?: boolean;
  readonly tooltipSide?: "top" | "bottom";
}) {
  return (
    <Tooltip label={label} side={tooltipSide}>
      <button
        type="button"
        aria-label={label}
        data-active={active || undefined}
        className={cn(
          "app-no-drag flex shrink-0 items-center justify-center rounded-button outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40",
          size === "header" ? "size-header-button" : "size-icon-button",
          primary || active ? "text-fg" : "text-icon",
          active && "bg-chip hover:bg-chip",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </Tooltip>
  );
}
