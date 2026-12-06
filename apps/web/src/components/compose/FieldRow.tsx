import type * as React from "react";

import { cn } from "~/lib/utils";

/** One line of the composer's header: a label, then the field, with a divider beneath. */
export function FieldRow({
  label,
  wraps = false,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { readonly label: string; readonly wraps?: boolean }) {
  return (
    <div
      className={cn(
        "relative flex min-h-field shrink-0 gap-3 border-b border-composer-divider px-5",
        wraps ? "items-start pt-2.5 pb-2.25" : "items-center",
        className,
      )}
      {...props}
    >
      <span
        className={cn("w-field-label shrink-0 text-secondary", wraps && "flex h-chip items-center")}
      >
        {label}
      </span>
      {children}
    </div>
  );
}
