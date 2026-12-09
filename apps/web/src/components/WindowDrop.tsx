import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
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
    const reset = () => {
      depth = 0;
      setDragging(false);
    };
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
      if (event.relatedTarget === null) {
        reset();
        return;
      }
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      reset();
      if (event.defaultPrevented || !carriesFiles(event)) return;
      event.preventDefault();
      startMessageWithFiles([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
      setDragging(false);
    };
  }, [composerOpen]);
  const visible = dragging && !composerOpen;
  return (
    <div
      aria-hidden={!visible}
      className={cn(
        "pointer-events-none fixed inset-0 z-[120] flex items-center justify-center bg-scrim transition-opacity duration-150 ease-(--ease-out-quick)",
        visible ? "opacity-100" : "opacity-0",
      )}
      data-window-drop={visible ? "open" : undefined}
    >
      <p className="text-subject text-fg">Drop to start a message</p>
    </div>
  );
}
