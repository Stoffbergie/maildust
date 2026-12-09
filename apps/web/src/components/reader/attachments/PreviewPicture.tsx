import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

function canZoomImage(el: HTMLImageElement | null): boolean {
  if (el === null || el.naturalWidth === 0) return false;
  return el.naturalWidth > el.clientWidth + 1 || el.naturalHeight > el.clientHeight + 1;
}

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
  const container = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const zoomTarget = useRef<{ readonly rx: number; readonly ry: number } | null>(null);

  useEffect(() => {
    const element = image.current;
    return () => element?.removeAttribute("src");
  }, []);

  useEffect(() => {
    const box = container.current;
    if (box === null || zoomed) return;
    const observer = new ResizeObserver(() => {
      setCanZoom(canZoomImage(image.current));
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [zoomed]);

  useEffect(() => {
    if (!zoomed) return;
    const target = zoomTarget.current;
    const box = container.current;
    const el = image.current;
    if (target === null || box === null || el === null) return;
    zoomTarget.current = null;
    const frame = requestAnimationFrame(() => {
      box.scrollLeft = Math.max(
        0,
        el.offsetLeft + target.rx * el.naturalWidth - box.clientWidth / 2,
      );
      box.scrollTop = Math.max(
        0,
        el.offsetTop + target.ry * el.naturalHeight - box.clientHeight / 2,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [zoomed]);

  return (
    <div
      ref={container}
      tabIndex={-1}
      className={cn(
        "relative flex size-full overflow-auto overscroll-contain bg-preview-ground p-6 outline-none",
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
          setLoaded(true);
          setCanZoom(canZoomImage(event.currentTarget));
        }}
        onError={onFailed}
        onClick={(event) => {
          if (!canZoom && !zoomed) return;
          if (!zoomed) {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              zoomTarget.current = {
                rx: (event.clientX - rect.left) / rect.width,
                ry: (event.clientY - rect.top) / rect.height,
              };
            }
          }
          setZoomed((current) => !current);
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
