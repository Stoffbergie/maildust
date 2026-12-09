import { Toast } from "@base-ui/react/toast";
import { XIcon } from "lucide-react";

import { type ToastData, toastManager } from "~/lib/toasts";
import { cn } from "~/lib/utils";

function ToastList() {
  const { toasts } = Toast.useToastManager<ToastData>();
  return toasts.map((toast) => (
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
      <Toast.Content className="mr-2 flex min-w-0 flex-col py-1.5">
        <Toast.Title
          className={cn("wrap-anywhere text-ui", toast.data?.tone === "error" && "text-danger")}
        />
        <Toast.Description className="wrap-anywhere text-label text-secondary" />
      </Toast.Content>
      <Toast.Action className="h-8 shrink-0 rounded-clip bg-send px-3 font-medium text-ui text-fg transition-[scale,filter] duration-120 ease-(--ease-out-quick) hover:brightness-110 active:[scale:var(--motion-press-scale)]" />
      <Toast.Close
        aria-label="Dismiss"
        className="flex size-8 shrink-0 items-center justify-center rounded-clip text-icon transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-soft active:[scale:var(--motion-press-icon-scale)]"
      >
        <XIcon size={14} strokeWidth={2.2} aria-hidden="true" />
      </Toast.Close>
    </Toast.Root>
  ));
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
