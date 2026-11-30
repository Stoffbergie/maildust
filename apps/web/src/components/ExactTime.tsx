import type * as React from "react";

import { formatLongDate } from "~/lib/utils";

import { Tooltip } from "./ui/tooltip";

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
    <Tooltip label={formatLongDate(iso)}>
      <time dateTime={iso} className={className}>
        {children}
      </time>
    </Tooltip>
  );
}
