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
        "relative flex min-h-field shrink-0 items-center gap-3 border-b border-composer-divider px-5",
        wraps && "py-2.25",
        className,
      )}
      {...props}
    >
      <span className="w-field-label shrink-0 text-secondary">{label}</span>
      {children}
    </div>
  );
}
