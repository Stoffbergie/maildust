import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

/**
 * A picture fitted to the pane on its paper-free ground. When it is larger than the pane, a click
 * shows it at full size to scroll around in, and another click fits it again.
 */
export function PreviewPicture({
  url,
  onFailed,
}: {
  readonly url: string;
  readonly onFailed: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [canZoom, setCanZoom] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const element = image.current;
    return () => element?.removeAttribute("src");
  }, []);
  return (
    <div
      tabIndex={-1}
      className={cn(
        "flex size-full overflow-auto bg-preview-ground p-6 outline-none",
        zoomed ? "items-start justify-start" : "items-center justify-center",
      )}
      data-preview-content="picture"
    >
      <img
        ref={image}
        src={url}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          const image = event.currentTarget;
          setLoaded(true);
          setCanZoom(
            image.naturalWidth > image.clientWidth + 1 ||
              image.naturalHeight > image.clientHeight + 1,
          );
        }}
        onError={onFailed}
        onClick={() => {
          if (canZoom || zoomed) setZoomed((current) => !current);
        }}
        className={cn(
          "m-auto transition-opacity duration-150 ease-out-quick",
          zoomed ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full object-contain",
          !zoomed && canZoom && "cursor-zoom-in",
          loaded ? "opacity-100" : "opacity-0",
        )}
        data-preview-picture={zoomed ? "full" : "fitted"}
      />
    </div>
  );
}
