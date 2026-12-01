import type * as React from "react";

/** A first-run or problem screen in place of the app: a title, then what to do. */
export function GateScreen({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="app-drag flex h-full items-center justify-center bg-ground px-6">
      <div className="app-no-drag flex max-w-[34rem] flex-col items-start gap-4" data-gate="">
        <h1 className="text-subject text-fg">{title}</h1>
        {children}
      </div>
    </div>
  );
}
