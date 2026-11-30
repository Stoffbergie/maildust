import type * as React from "react";

import { cn } from "~/lib/utils";

/**
 * A worded button. `soft` is the quiet filled button the composer sends with; `plain` is text on
 * the ground that fills on hover.
 */
export function Button({
  tone = "soft",
  className,
  ...props
}: React.ComponentProps<"button"> & { readonly tone?: "soft" | "plain" }) {
  return (
    <button
      type="button"
      className={cn(
        "app-no-drag inline-flex h-icon-button shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-button px-3.5 font-medium text-ui outline-none disabled:pointer-events-none disabled:opacity-45",
        tone === "soft" ? "bg-send text-fg hover:brightness-110" : "text-fg-read hover:bg-soft",
        className,
      )}
      {...props}
    />
  );
}
