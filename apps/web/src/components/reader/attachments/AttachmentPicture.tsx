import { useState } from "react";

import { cn } from "~/lib/utils";

export type PictureLoad = "loading" | "loaded" | "failed";

/**
 * A picture of an attachment drawn into space already kept for it: invisible until decoded, so
 * nothing half-drawn shows, and empty if it fails. `attempt` changes the address to ask again.
 */
export function AttachmentPicture({
  url,
  attempt,
  className,
  onLoadChange,
}: {
  readonly url: string | null;
  readonly attempt: number;
  readonly className?: string;
  readonly onLoadChange?: (load: PictureLoad) => void;
}) {
  const [load, setLoad] = useState<PictureLoad>("loading");
  if (url === null) return null;
  const source = attempt === 0 ? url : `${url}&attempt=${attempt}`;
  const report = (next: PictureLoad) => {
    setLoad(next);
    onLoadChange?.(next);
  };
  return (
    <img
      key={source}
      src={source}
      alt=""
      draggable={false}
      decoding="async"
      onLoad={() => report("loaded")}
      onError={() => report("failed")}
      className={cn(
        "transition-opacity duration-150 ease-out-quick",
        load === "loaded" ? "opacity-100" : "opacity-0",
        className,
      )}
      data-attachment-picture={load}
    />
  );
}
