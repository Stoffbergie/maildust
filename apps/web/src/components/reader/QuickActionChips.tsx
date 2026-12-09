import { useAtomValue } from "@effect/atom-react";
import type { MessageDetail } from "@maildust/contracts";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { copiedCodeAtom, copyCode, openMainAction } from "~/state/quickActions";

import { ICON } from "../ui/icons";
import { StableLabel } from "../ui/stable-label";

const CHIP_CLASS =
  "flex h-attachment min-w-0 max-w-[min(20rem,100%)] items-center gap-2.5 rounded-row bg-soft pr-3.5 pl-2.75 text-left transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-chip focus-visible:bg-chip active:[scale:var(--motion-press-scale)]";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * What a transactional message is for, one quiet chip each: its code, copied with a click, and its
 * main button, opened with a click. Nothing appears on a message that has neither.
 */
export function QuickActionChips({ detail }: { readonly detail: MessageDetail }) {
  const copiedId = useAtomValue(copiedCodeAtom);
  const code = detail.quickActions?.code ?? null;
  const action = detail.quickActions?.action ?? null;
  if (code === null && action === null) return null;
  const copied = copiedId === detail.summary.id;
  return (
    <div className="flex flex-wrap gap-2.5 pb-5.5" data-quick-actions="">
      {code === null ? null : (
        <button
          type="button"
          onClick={() => void copyCode(detail)}
          aria-label={`Copy the code ${code.shown}`}
          className={CHIP_CLASS}
          data-quick-code={code.value}
        >
          <span className="relative grid size-4 shrink-0 place-items-center" aria-hidden="true">
            <CopyIcon
              {...ICON}
              className={cn(
                "col-start-1 row-start-1 text-icon transition-[opacity,scale] duration-150 ease-(--ease-out-quick) motion-reduce:scale-100",
                copied ? "scale-75 opacity-0" : "scale-100 opacity-100",
              )}
            />
            <CheckIcon
              {...ICON}
              className={cn(
                "col-start-1 row-start-1 text-fg transition-[opacity,scale] duration-150 ease-(--ease-out-quick) motion-reduce:scale-100",
                copied ? "scale-100 opacity-100" : "scale-75 opacity-0",
              )}
            />
          </span>
          <span className="tabular min-w-0 truncate font-medium text-fg tracking-wide">
            {code.shown}
          </span>
          <StableLabel
            labels={["Code", "Copied"]}
            shown={copied ? "Copied" : "Code"}
            className="shrink-0 text-meta text-secondary"
          />
        </button>
      )}
      {action === null ? null : (
        <button
          type="button"
          onClick={() => openMainAction(detail)}
          className={CHIP_CLASS}
          data-quick-action={action.label}
        >
          <ArrowUpRightIcon {...ICON} className="shrink-0 text-icon" aria-hidden="true" />
          <span className="min-w-0 truncate text-fg-body">{action.label}</span>
          <span className="min-w-0 shrink truncate text-meta text-secondary">
            {hostOf(action.url)}
          </span>
        </button>
      )}
    </div>
  );
}
