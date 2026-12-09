import { useAtomValue } from "@effect/atom-react";

import { linkDestination } from "~/lib/linkWrappers";
import { cn } from "~/lib/utils";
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

/** An address in the small bar the app shows for a hovered link. */
export function LinkAddressBar({
  address,
  className,
}: {
  readonly address: string;
  readonly className: string;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute z-10 truncate rounded-button border border-popover-border bg-popover px-2 py-1 text-label text-secondary shadow-popover transition-opacity duration-100 ease-(--ease-out-quick) starting:opacity-0",
        className,
      )}
      data-link-status=""
    >
      {readable(address)}
    </div>
  );
}

/**
 * Where a hovered link in the message goes, at the bottom corner of the pane, and nothing else: the
 * destination a wrapping service carries inside the link, which is also where a click goes.
 */
export function LinkStatus() {
  const href = useAtomValue(hoveredLinkAtom);
  if (href === null) return null;
  return (
    <LinkAddressBar
      address={href}
      className="bottom-3 left-reader max-w-[min(36rem,calc(100%-88px))]"
    />
  );
}
