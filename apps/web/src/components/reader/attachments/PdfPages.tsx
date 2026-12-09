import type { PDFDocumentProxy } from "pdfjs-dist";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import type { PageSize } from "./pdfDocument";
import { withPlaceKeys } from "./tableText";

const PAGE_GAP = 16;
const SIDE_PADDING = 24;
const TOP_PADDING = 24;
const MAX_PAGE_WIDTH = 980;

type PdfModule = typeof import("./pdfDocument");

function loadPdfModule() {
  return import("./pdfDocument");
}

type PdfState =
  | { readonly _tag: "loading" }
  | { readonly _tag: "failed" }
  | {
      readonly _tag: "ready";
      readonly module: PdfModule;
      readonly document: PDFDocumentProxy;
      readonly pageSizes: ReadonlyArray<PageSize>;
    };

function PdfPage({
  module,
  document,
  number,
  width,
  size,
  root,
}: {
  readonly module: PdfModule;
  readonly document: PDFDocumentProxy;
  readonly number: number;
  readonly width: number;
  readonly size: PageSize;
  readonly root: HTMLDivElement;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const scale = width / size.width;
  const height = Math.round(size.height * scale);

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.some((entry) => entry.isIntersecting)),
      { root, rootMargin: "100% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);

  useEffect(() => {
    const canvasElement = canvas.current;
    const textElement = text.current;
    if (!near || canvasElement === null || textElement === null) return;
    let drawn: { readonly cancel: () => void } | null = null;
    let cancelled = false;
    void document.getPage(number).then((page) => {
      if (!cancelled) drawn = module.drawPage(page, canvasElement, textElement, scale);
    });
    return () => {
      cancelled = true;
      drawn?.cancel();
      canvasElement.width = 0;
      canvasElement.height = 0;
      textElement.replaceChildren();
    };
  }, [near, document, module, number, scale]);

  const style = {
    width,
    height,
    "--total-scale-factor": String(scale),
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  } as CSSProperties;
  return (
    <div
      ref={box}
      className="relative shrink-0 overflow-hidden rounded-page bg-paper"
      style={style}
      data-pdf-page={number}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" />
      <div ref={text} className="textLayer" />
    </div>
  );
}

function pageAt(offset: number, tops: ReadonlyArray<number>): number {
  let page = 1;
  for (const [index, top] of tops.entries()) {
    if (top <= offset) page = index + 1;
  }
  return page;
}

/**
 * Every page of a PDF at the pane's width, drawn by the app with selectable text. Pages are laid
 * out at their sizes at once and drawn only near the view; those far away let their pixels go.
 */
export function PdfPages({
  url,
  onDetail,
  onFailed,
}: {
  readonly url: string;
  readonly onDetail: (detail: string) => void;
  readonly onFailed: () => void;
}) {
  const [state, setState] = useState<PdfState>({ _tag: "loading" });
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let destroy: (() => void) | null = null;
    const load = async () => {
      const module = await loadPdfModule();
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || response.status === 204) throw new Error("No PDF");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      const task = module.openPdf(bytes);
      destroy = () => void task.destroy();
      const document = await task.promise;
      const pageSizes = await module.pageSizesOf(document);
      if (!controller.signal.aborted) setState({ _tag: "ready", module, document, pageSizes });
    };
    load().catch(() => {
      if (controller.signal.aborted) return;
      setState({ _tag: "failed" });
      onFailed();
    });
    return () => {
      controller.abort();
      destroy?.();
    };
  }, [url, onFailed]);

  useEffect(() => {
    if (scroller === null) return;
    const observer = new ResizeObserver(() => setWidth(scroller.clientWidth));
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);

  const pageWidth = Math.max(0, Math.min(width - SIDE_PADDING * 2, MAX_PAGE_WIDTH));
  const sizes = state._tag === "ready" ? state.pageSizes : [];
  const tops: Array<number> = [];
  let running = TOP_PADDING;
  for (const size of sizes) {
    tops.push(running);
    running += Math.round(size.height * (pageWidth / size.width)) + PAGE_GAP;
  }
  const pageCount = state._tag === "ready" ? state.document.numPages : 0;

  const report = () => {
    if (scroller === null || pageCount === 0) return;
    const page = pageAt(scroller.scrollTop + scroller.clientHeight / 3, tops);
    onDetail(`Page ${page.toLocaleString()} of ${pageCount.toLocaleString()}`);
  };
  useEffect(report);

  return (
    <div
      ref={setScroller}
      tabIndex={-1}
      onScroll={report}
      className="flex size-full flex-col items-center overflow-y-auto overscroll-contain bg-preview-ground outline-none [scrollbar-gutter:stable]"
      style={{ gap: PAGE_GAP, paddingTop: TOP_PADDING, paddingBottom: TOP_PADDING }}
      data-preview-content="pdf"
    >
      {state._tag === "ready" && scroller !== null && pageWidth > 0
        ? withPlaceKeys(state.pageSizes, "page").map((page, index) => (
            <PdfPage
              key={page.key}
              module={state.module}
              document={state.document}
              number={index + 1}
              width={pageWidth}
              size={page.value}
              root={scroller}
            />
          ))
        : null}
    </div>
  );
}
