import { cn } from "~/lib/utils";

/**
 * Reserves the widest label's width across state swaps so adjacent controls never shift.
 */
export function StableLabel({
  labels,
  shown,
  className,
}: {
  readonly labels: ReadonlyArray<string>;
  readonly shown: string;
  readonly className?: string;
}) {
  if (!labels.includes(shown)) return <span className={className}>{shown}</span>;
  return (
    <span className={cn("inline-grid", className)}>
      {labels.map((label) => (
        <span key={label} className={cn("col-start-1 row-start-1", label !== shown && "invisible")}>
          {label}
        </span>
      ))}
    </span>
  );
}
