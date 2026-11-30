import { useAtomValue } from "@effect/atom-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { type PaneWidths, paneWidthsAtom, persistPaneWidths, setPaneWidth } from "~/state/ui";

/** A one pixel divider with a wider grab area; dragging resizes the pane to its left. */
export function ResizeHandle({ pane }: { readonly pane: keyof PaneWidths }) {
  const width = useAtomValue(paneWidthsAtom, (widths) => widths[pane]);
  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = appAtomRegistry.get(paneWidthsAtom)[pane];
    const onMove = (moveEvent: PointerEvent) =>
      setPaneWidth(pane, startWidth + moveEvent.clientX - startX);
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      persistPaneWidths();
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  }
  return (
    <div className="relative z-10 w-px shrink-0 bg-border">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-label={pane === "sidebar" ? "Resize mailboxes" : "Resize message list"}
        className="app-no-drag absolute inset-y-0 -left-[3px] w-[7px] cursor-col-resize"
        onPointerDown={startDrag}
        onDoubleClick={() => {
          setPaneWidth(pane, pane === "sidebar" ? 224 : 380);
          persistPaneWidths();
        }}
      />
    </div>
  );
}
