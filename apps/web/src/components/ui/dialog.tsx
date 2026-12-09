import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "~/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTitle = DialogPrimitive.Title;
const DialogClose = DialogPrimitive.Close;

/**
 * A window over the app, centred and set down from the top like the composer. The app behind it
 * fades to a third of its strength.
 */
function DialogPopup({ className, children, ...props }: DialogPrimitive.Popup.Props) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <DialogPrimitive.Popup
        className={cn(
          "app-no-drag fixed top-composer-top left-1/2 z-50 flex max-h-[calc(100vh-var(--spacing-composer-top)-40px)] w-[min(var(--spacing-composer),calc(100vw-32px))] -translate-x-1/2 flex-col overflow-clip rounded-composer border border-composer-border bg-composer text-fg shadow-composer outline-none transition-[opacity,translate] duration-150 ease-(--ease-out-quick) data-ending-style:translate-y-1 data-ending-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:opacity-0",
          className,
        )}
        data-slot="dialog-popup"
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

/**
 * A question over the app, small and in the middle of the window, on the same scrim. Clicking
 * outside it or Escape closes it without an answer.
 */
function QuestionPopup({ className, children, ...props }: DialogPrimitive.Popup.Props) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <DialogPrimitive.Popup
        className={cn(
          "app-no-drag fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(440px,calc(100vw-32px))] flex-col overflow-y-auto overscroll-contain rounded-composer border border-composer-border bg-composer p-[22px] text-fg shadow-composer outline-none transition-[opacity,translate] duration-150 ease-(--ease-out-quick) data-ending-style:translate-y-1 data-ending-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:opacity-0",
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

const DialogDescription = DialogPrimitive.Description;

export { Dialog, DialogClose, DialogDescription, DialogPopup, DialogTitle, QuestionPopup };
