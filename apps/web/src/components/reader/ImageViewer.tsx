import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";

import { enlargeImage, enlargedImageAtom } from "~/state/messageView";

/** An image from a message, as large as the window allows. A click or Escape closes it. */
export function ImageViewer() {
  const source = useAtomValue(enlargedImageAtom);
  return (
    <DialogPrimitive.Root
      open={source !== null}
      onOpenChange={(open) => {
        if (!open) enlargeImage(null);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <DialogPrimitive.Popup
          className="app-no-drag fixed inset-0 z-50 flex items-center justify-center p-10 outline-none transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
          onClick={() => enlargeImage(null)}
          data-image-viewer=""
          data-slot="dialog-popup"
        >
          <DialogPrimitive.Title className="sr-only">Image</DialogPrimitive.Title>
          {source === null ? null : (
            <img
              src={source}
              alt=""
              className="max-h-full max-w-full rounded-row bg-paper object-contain shadow-composer"
              data-enlarged-image=""
            />
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
