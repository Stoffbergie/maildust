import { useAtomValue } from "@effect/atom-react";

import { hoveredLinkAtom } from "~/state/messageView";

function readable(href: string): string {
  if (/^mailto:/i.test(href)) return href.slice("mailto:".length).split("?")[0] ?? href;
  return href;
}

/** Where a hovered link in the message goes, at the bottom corner of the pane, and nothing else. */
export function LinkStatus() {
  const href = useAtomValue(hoveredLinkAtom);
  if (href === null) return null;
  return (
    <div
      className="pointer-events-none absolute bottom-3 left-reader z-10 max-w-[min(36rem,calc(100%-88px))] truncate rounded-button border border-popover-border bg-popover px-2 py-1 text-label text-secondary shadow-popover"
      data-link-status=""
    >
      {readable(href)}
    </div>
  );
}
