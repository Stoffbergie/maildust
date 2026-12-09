import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { enlargeImage, enlargedImageAtom } from "~/state/messageView";

/** An image from a message, as large as the window allows. A click or Escape closes it. */
export function ImageViewer() {
  const source = useAtomValue(enlargedImageAtom);
  const [lastSource, setLastSource] = useState<string | null>(source);
  if (source !== null && source !== lastSource) setLastSource(source);
  const shown = source ?? lastSource;
  return (
    <DialogPrimitive.Root
      open={source !== null}
      onOpenChange={(open) => {
        if (!open) enlargeImage(null);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setLastSource(null);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-scrim transition-opacity duration-180 ease-(--ease-out-quick) data-starting-style:opacity-0 data-ending-style:duration-120 data-ending-style:opacity-0 data-ending-style:pointer-events-none" />
        <DialogPrimitive.Popup
          className="app-no-drag fixed inset-0 z-50 flex origin-center cursor-zoom-out items-center justify-center p-10 outline-none transition-[opacity,scale] duration-180 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-viewer-scale)] data-starting-style:opacity-0 data-ending-style:duration-120 data-ending-style:[scale:var(--motion-viewer-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none"
          onClick={() => enlargeImage(null)}
          data-image-viewer=""
          data-slot="dialog-popup"
        >
          <DialogPrimitive.Title className="sr-only">Image</DialogPrimitive.Title>
          {shown === null ? null : (
            <img
              src={shown}
              alt=""
              className="max-h-full max-w-full rounded-row bg-paper object-contain ring-1 ring-composer-border shadow-composer"
              data-enlarged-image=""
            />
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
