import { useLayoutEffect, useRef } from "react";

const FAR_DOWN_SHARE = 0.4;
const TOP_GAP = 16;

/**
 * Opens a long conversation at its first unread message: when that message starts far down the
 * pane, the pane scrolls so it sits at the top before anything is painted.
 */
export function useOpenAtFirstUnread(options: {
  readonly firstUnreadId: string | null;
  readonly ready: boolean;
  readonly onScroll: () => void;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const { firstUnreadId, ready, onScroll } = options;
  useLayoutEffect(() => {
    if (done.current || !ready) return;
    done.current = true;
    if (firstUnreadId === null) return;
    const root = anchor.current;
    const pane = root?.closest<HTMLElement>("[data-reader-scroll]");
    const message = root?.querySelector<HTMLElement>(`[data-message-id="${firstUnreadId}"]`);
    if (pane === null || pane === undefined || message === null || message === undefined) return;
    const top = message.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    if (top < pane.clientHeight * FAR_DOWN_SHARE) return;
    onScroll();
    pane.scrollTop = Math.max(0, top - TOP_GAP);
  }, [firstUnreadId, ready, onScroll]);
  return anchor;
}
