import { useAtomValue } from "@effect/atom-react";
import type { Address } from "@mailbridge/contracts";
import { useEffect } from "react";

import { avatarHue, initials } from "~/lib/addresses";
import { cn } from "~/lib/utils";
import { requestSenderIcon, senderIconsAtom } from "~/state/senderIcons";

/**
 * A sender's icon in a fixed square, so nothing moves when it arrives. A quiet monogram holds the
 * space; the icon replaces it only once fully decoded, and a sender without one keeps the monogram.
 */
export function SenderAvatar({
  address,
  size,
  className,
}: {
  readonly address: Address;
  readonly size: 20 | 28;
  readonly className?: string;
}) {
  const id = address.address.trim().toLowerCase();
  const icon = useAtomValue(senderIconsAtom).get(id) ?? null;
  useEffect(() => {
    requestSenderIcon(id);
  }, [id]);
  const hue = avatarHue(address);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold",
        size === 20 ? "size-5 text-[9.5px]" : "size-7 text-[11px]",
        className,
      )}
      style={{
        background: `light-dark(oklch(0.92 0.03 ${hue}), oklch(0.32 0.035 ${hue}))`,
        color: `light-dark(oklch(0.4 0.07 ${hue}), oklch(0.86 0.05 ${hue}))`,
      }}
      data-sender-avatar={icon === null ? "monogram" : "icon"}
    >
      {icon === null ? (
        initials(address)
      ) : (
        <img src={icon} alt="" className="absolute inset-0 size-full bg-paper object-cover" />
      )}
    </span>
  );
}
