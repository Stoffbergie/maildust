import { useAtomValue } from "@effect/atom-react";
import type { Address } from "@mailbridge/contracts";
import { useEffect } from "react";

import { initials, tintIndex } from "~/lib/addresses";
import { cn } from "~/lib/utils";
import { ownAddressesAtom } from "~/state/places";
import {
  type SenderIconSize,
  requestSenderIcon,
  senderIconKey,
  senderIconsAtom,
} from "~/state/senderIcons";

const SIZE_CLASSES: Record<SenderIconSize, string> = {
  20: "size-5 text-mono-20",
  28: "size-7 text-mono-28",
  36: "size-9 text-mono-36",
};

/**
 * A sender's round icon. Its space is always reserved: a monogram on a tint chosen from the
 * address holds it, and a real picture replaces the monogram only once fully decoded, so nothing
 * shifts or flickers. A sender with no picture keeps the monogram.
 */
export function SenderAvatar({
  address,
  size,
  className,
}: {
  readonly address: Address;
  readonly size: SenderIconSize;
  readonly className?: string;
}) {
  const id = address.address.trim().toLowerCase();
  const icon = useAtomValue(senderIconsAtom).get(senderIconKey(id, size)) ?? null;
  const own = useAtomValue(ownAddressesAtom).has(id);
  useEffect(() => {
    requestSenderIcon(id, size);
  }, [id, size]);
  const showsMonogram = icon === null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "sender-icon relative inline-flex shrink-0 select-none items-center justify-center font-semibold",
        showsMonogram && "overflow-hidden rounded-full",
        SIZE_CLASSES[size],
        className,
      )}
      data-tint={own ? "own" : String(tintIndex(address))}
      data-sender-avatar={showsMonogram ? "monogram" : "icon"}
    >
      {showsMonogram ? (
        initials(address)
      ) : (
        <img src={icon} alt="" className="absolute inset-0 size-full" />
      )}
    </span>
  );
}
