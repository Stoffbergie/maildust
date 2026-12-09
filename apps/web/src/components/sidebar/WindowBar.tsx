import { useSyncExternalStore } from "react";

import { isDesktop } from "~/lib/desktop";
import { isWindowFullScreen, subscribeWindowActivity } from "~/lib/windowActivity";
import { toggleSidebar } from "~/state/ui";

import { IconButton } from "../ui/icon-button";
import { SidebarToggleGlyph } from "../ui/icons";

/**
 * The window's buttons and the sidebar toggle. The real macOS buttons are drawn by the system over
 * the reserved space at the left of the top line; the toggle sits at the sidebar's right edge, or
 * just after the buttons when the sidebar is folded away.
 */
export function WindowBar({ placement }: { readonly placement: "sidebar" | "list" }) {
  const fullScreen = useSyncExternalStore(subscribeWindowActivity, isWindowFullScreen, () => false);
  const showWindowButtons = isDesktop() && !fullScreen;
  if (placement === "list") {
    return (
      <div className="flex shrink-0 items-center gap-3.5" data-window-bar="list">
        {showWindowButtons ? (
          <span className="h-3 w-window-buttons shrink-0" aria-hidden="true" />
        ) : null}
        <IconButton label="Show the sidebar" size="header" onClick={toggleSidebar}>
          <SidebarToggleGlyph />
        </IconButton>
      </div>
    );
  }
  return (
    <div
      className="app-drag flex h-topline shrink-0 items-center pt-topline-pad pl-1"
      data-window-bar="sidebar"
    >
      {showWindowButtons ? (
        <span className="h-3 w-window-buttons shrink-0" aria-hidden="true" />
      ) : null}
      <span className="flex-1" />
      <IconButton label="Hide the sidebar" onClick={toggleSidebar} className="-mr-2">
        <SidebarToggleGlyph />
      </IconButton>
    </div>
  );
}
