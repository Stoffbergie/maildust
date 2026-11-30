import type { AttachmentId, MessageRef } from "@mailbridge/contracts";
import type * as React from "react";

/**
 * Lets an attachment be dragged out of the app to Finder or another app, as the real file. Only
 * the desktop app can hand a file to the Mac; in a browser the chip is not draggable.
 */
export function attachmentDragProps(
  message: MessageRef,
  attachmentId: AttachmentId,
): Pick<React.ComponentProps<"div">, "draggable" | "onDragStart"> {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return {};
  return {
    draggable: true,
    onDragStart: (event) => {
      event.preventDefault();
      void desktop.startAttachmentDrag(message, attachmentId);
    },
  };
}
