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
      className="absolute right-0 bottom-0 left-0 mx-auto flex w-fit max-w-[min(32rem,calc(100vw-32px))] items-center gap-3 rounded-popover border border-popover-border bg-popover py-1.5 pr-1.5 pl-3.5 text-fg shadow-popover transition-[opacity,translate] duration-150 [translate:0_calc(var(--toast-index)*-8px)] data-ending-style:opacity-0 data-limited:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0"
      data-toast={toast.data?.tone ?? "neutral"}
    >
      <Toast.Content className="flex min-w-0 flex-col py-1">
        <Toast.Title
          className={cn("wrap-anywhere text-ui", toast.data?.tone === "error" && "text-danger")}
        />
        <Toast.Description className="wrap-anywhere text-label text-secondary" />
      </Toast.Content>
      <Toast.Action className="h-8 shrink-0 rounded-button bg-send px-3 font-medium text-ui text-fg hover:brightness-110" />
      <Toast.Close
        aria-label="Dismiss"
        className="flex size-8 shrink-0 items-center justify-center rounded-button text-icon hover:bg-soft"
      >
        <XIcon size={14} strokeWidth={2.2} />
      </Toast.Close>
    </Toast.Root>
  ));
}

export function Toaster({ children }: { readonly children: React.ReactNode }) {
  return (
    <Toast.Provider toastManager={toastManager} limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="app-no-drag fixed right-4 bottom-6 left-4 z-[150] mx-auto h-0">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
