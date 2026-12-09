import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { cn } from "~/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTitle = DialogPrimitive.Title;
const DialogClose = DialogPrimitive.Close;

const BACKDROP_MOTION =
  "transition-opacity duration-180 ease-(--ease-out-quick) data-starting-style:opacity-0 data-ending-style:duration-120 data-ending-style:opacity-0 data-ending-style:pointer-events-none";

const POPUP_MOTION =
  "origin-center transition-[opacity,translate,scale] duration-180 ease-(--ease-out-quick) data-starting-style:opacity-0 data-starting-style:[translate:0_var(--motion-dialog-y)] data-starting-style:[scale:var(--motion-modal-scale)] data-ending-style:duration-120 data-ending-style:opacity-0 data-ending-style:[translate:0_var(--motion-dialog-y)] data-ending-style:[scale:var(--motion-modal-scale)] data-ending-style:pointer-events-none";

/**
 * A window over the app, centred and set down from the top like the composer. The app behind it
 * fades to a third of its strength.
 */
function DialogPopup({
  className,
  children,
  instant = false,
  ...props
}: DialogPrimitive.Popup.Props & { readonly instant?: boolean }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        className={cn("fixed inset-0 z-50 bg-scrim", !instant && BACKDROP_MOTION)}
      />
      <DialogPrimitive.Popup
        className={cn(
          "app-no-drag fixed inset-x-0 top-composer-top z-50 mx-auto flex max-h-[calc(100vh-var(--spacing-composer-top)-40px)] w-[min(var(--spacing-composer),calc(100vw-32px))] flex-col overflow-clip rounded-composer border border-composer-border bg-composer text-fg shadow-composer outline-none",
          !instant && POPUP_MOTION,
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
      <DialogPrimitive.Backdrop className={cn("fixed inset-0 z-50 bg-scrim", BACKDROP_MOTION)} />
      <DialogPrimitive.Popup
        className={cn(
          "app-no-drag fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(440px,calc(100vw-32px))] flex-col overflow-y-auto overscroll-contain rounded-composer border border-composer-border bg-composer p-[22px] text-fg shadow-composer outline-none",
          POPUP_MOTION,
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

const DialogDescription = DialogPrimitive.Description;

export { Dialog, DialogClose, DialogDescription, DialogPopup, DialogTitle, QuestionPopup };
