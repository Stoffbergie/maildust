import { Toast } from "@base-ui/react/toast";
import { XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { type ToastData, toastManager } from "~/lib/toasts";

function ToastList() {
  const { toasts } = Toast.useToastManager<ToastData>();
  return toasts.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      className={cn(
        "absolute right-0 bottom-0 left-0 mx-auto flex w-fit max-w-[min(30rem,calc(100vw-2rem))] items-center gap-3 rounded-lg border border-hairline bg-surface py-2 pr-2 pl-3.5 text-foreground shadow-[0_12px_32px_-12px_rgb(0_0_0/40%)] transition-[opacity,translate] duration-150 [translate:0_calc(var(--toast-index)*-0.5rem)] data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-limited:opacity-0 dark:shadow-[0_16px_40px_-12px_rgb(0_0_0/80%)]",
        toast.data?.tone === "error" && "border-destructive/40",
      )}
    >
      <Toast.Content className="flex min-w-0 flex-col">
        <Toast.Title className="font-medium text-[13.5px]" />
        <Toast.Description className="text-muted-foreground text-[13px]" />
      </Toast.Content>
      <Toast.Action className="h-7 shrink-0 rounded-md px-2.5 font-medium text-[13.5px] text-accent hover:bg-accent-tint" />
      <Toast.Close
        aria-label="Dismiss"
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06]"
      >
        <XIcon className="size-3.5" />
      </Toast.Close>
    </Toast.Root>
  ));
}

export function Toaster({ children }: { readonly children: React.ReactNode }) {
  return (
    <Toast.Provider toastManager={toastManager} limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="app-no-drag fixed right-4 bottom-[calc(var(--hintbar-height)+14px)] left-4 z-[150] mx-auto h-0">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
