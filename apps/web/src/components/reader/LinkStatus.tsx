import { useAtomValue } from "@effect/atom-react";

import { linkDestination } from "~/lib/linkWrappers";
import { hoveredLinkAtom } from "~/state/messageView";

/**
 * A link as the bar shows it: where it really goes, without any `user:pass@` in front of the
 * host, which can push the real host out of view.
 */
function readable(href: string): string {
  const trimmed = href.trim();
  if (/^mailto:/i.test(trimmed)) return trimmed.slice("mailto:".length).split("?")[0] ?? trimmed;
  const destination = linkDestination(trimmed);
  try {
    const url = new URL(destination);
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return destination;
  }
}

/**
 * Where a hovered link in the message goes, at the bottom corner of the pane, and nothing else: the
 * destination a wrapping service carries inside the link, which is also where a click goes.
 */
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
