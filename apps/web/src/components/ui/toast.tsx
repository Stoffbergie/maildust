import { Toast } from "@base-ui/react/toast";
import { XIcon } from "lucide-react";

import { type ToastData, type ToastProgress, toastManager } from "~/lib/toasts";
import { cn } from "~/lib/utils";

const RING_RADIUS = 6.75;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function clampedPercent(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent)));
}

function ToastProgressRing({ progress }: { readonly progress: ToastProgress }) {
  if (progress.kind === "indeterminate") {
    return (
      <svg
        viewBox="0 0 18 18"
        className="mr-1.5 size-4 shrink-0 animate-spin text-fg motion-reduce:animate-none"
        aria-hidden="true"
        data-toast-spinner="indeterminate"
      >
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          className="opacity-20"
        />
        <circle
          cx="9"
          cy="9"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={`${RING_CIRCUMFERENCE * 0.28} ${RING_CIRCUMFERENCE}`}
        />
      </svg>
    );
  }
  const percent = clampedPercent(progress.percent);
  const dashOffset = RING_CIRCUMFERENCE * (1 - percent / 100);
  return (
    <svg
      viewBox="0 0 18 18"
      className="mr-1.5 size-4 shrink-0 -rotate-90 text-fg"
      role="progressbar"
      aria-label="Download progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      data-toast-spinner="determinate"
    >
      <circle
        cx="9"
        cy="9"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        className="opacity-20"
      />
      <circle
        cx="9"
        cy="9"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={dashOffset}
        className="transition-[stroke-dashoffset] duration-200 ease-out motion-reduce:transition-none"
      />
    </svg>
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager<ToastData>();
  return toasts.map((toast) => {
    const progress = toast.data?.progress;
    return (
      <Toast.Root
        key={toast.id}
        toast={toast}
        swipeDirection="down"
        className={cn(
          "pointer-events-auto absolute right-0 bottom-0 left-0 mx-auto flex w-fit max-w-[min(32rem,calc(100vw-32px))] origin-bottom select-none touch-pan-x items-center gap-1 rounded-popover border border-popover-border bg-popover py-1 pr-1 pl-3.5 text-fg shadow-popover",
          "[z-index:calc(1000-var(--toast-index))]",
          "[transform:translateY(calc(var(--toast-index)*-8px+var(--toast-swipe-movement-y,0px)))_scale(calc(1-var(--toast-index)*0.05))]",
          "data-expanded:[transform:translateY(calc(var(--toast-offset-y,0px)*-1+var(--toast-index)*-8px+var(--toast-swipe-movement-y,0px)))_scale(1)]",
          "transition-[opacity,transform] duration-250 ease-(--ease-out-quick) motion-reduce:transition-opacity data-swiping:transition-none",
          "data-starting-style:[transform:translateY(var(--motion-toast-y))] data-starting-style:opacity-0",
          "data-ending-style:[transform:translateY(var(--motion-toast-y))] data-ending-style:opacity-0 data-ending-style:pointer-events-none",
          "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y,0px)+150%))]",
          "data-limited:opacity-0 data-limited:pointer-events-none",
          "after:absolute after:top-full after:left-0 after:h-[9px] after:w-full after:content-['']",
        )}
        data-toast={toast.data?.tone ?? "neutral"}
      >
        {progress === undefined ? null : <ToastProgressRing progress={progress} />}
        <Toast.Content className="mr-2 flex min-w-0 flex-col py-1.5">
          <Toast.Title
            className={cn("wrap-anywhere text-ui", toast.data?.tone === "error" && "text-danger")}
          />
          <Toast.Description className="wrap-anywhere text-label text-secondary" />
        </Toast.Content>
        {progress?.kind === "determinate" ? (
          <span
            aria-hidden="true"
            className="tabular mr-1 shrink-0 text-label text-secondary"
            data-toast-progress-percent=""
          >
            {clampedPercent(progress.percent)}%
          </span>
        ) : null}
        <Toast.Action className="h-8 shrink-0 rounded-clip bg-send px-3 font-medium text-ui text-fg transition-[scale,filter] duration-120 ease-(--ease-out-quick) hover:brightness-110 active:[scale:var(--motion-press-scale)]" />
        <Toast.Close
          aria-label="Dismiss"
          className="flex size-8 shrink-0 items-center justify-center rounded-clip text-icon transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-soft active:[scale:var(--motion-press-icon-scale)]"
        >
          <XIcon size={14} strokeWidth={2.2} aria-hidden="true" />
        </Toast.Close>
      </Toast.Root>
    );
  });
}

export function Toaster({ children }: { readonly children: React.ReactNode }) {
  return (
    <Toast.Provider toastManager={toastManager} limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="app-no-drag pointer-events-none fixed right-4 bottom-6 left-4 z-[150] mx-auto h-0">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
