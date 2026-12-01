import type * as React from "react";

import { cn } from "~/lib/utils";

const TONES = {
  soft: "bg-send text-fg hover:brightness-110",
  plain: "text-fg-read hover:bg-soft",
  main: "bg-fg text-ground hover:opacity-90",
} as const;

/**
 * A worded button. `soft` is the quiet filled button the composer sends with; `plain` is text on
 * the ground that fills on hover; `main` is the answer Enter gives in a question, in the text
 * colour.
 */
export function Button({
  tone = "soft",
  className,
  ...props
}: React.ComponentProps<"button"> & { readonly tone?: keyof typeof TONES }) {
  return (
    <button
      type="button"
      className={cn(
        "app-no-drag inline-flex h-icon-button shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-button px-3.5 font-medium text-ui outline-none disabled:pointer-events-none disabled:opacity-45",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
