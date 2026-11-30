import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";

import { openDraftIdAtom } from "~/state/compose";
import { startMessageWithFiles } from "~/state/composeFromMac";

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

/** Files dropped anywhere on the window start a new message with them attached. */
export function WindowDrop() {
  const composerOpen = useAtomValue(openDraftIdAtom) !== null;
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (composerOpen) return;
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      depth = 0;
      setDragging(false);
      if (event.defaultPrevented || !carriesFiles(event)) return;
      event.preventDefault();
      startMessageWithFiles([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      setDragging(false);
    };
  }, [composerOpen]);
  if (!dragging || composerOpen) return null;
  return (
    <div
      className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center bg-scrim"
      data-window-drop=""
    >
      <p className="text-subject text-fg">Drop to start a message</p>
    </div>
  );
}
