import {
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFPageProxy,
  TextLayer,
  getDocument,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

import { canvasRatio } from "./pdfCanvas";

GlobalWorkerOptions.workerSrc = workerUrl;

/** Pages past this are not laid out; a longer PDF opens in another app. */
export const MAX_PAGES = 500;

export interface PageSize {
  readonly width: number;
  readonly height: number;
}

export interface LoadedPdf {
  readonly document: PDFDocumentProxy;
  readonly pageSizes: ReadonlyArray<PageSize>;
}

function assetFolder(folder: string): string {
  return new URL(`/pdfjs/${folder}/`, window.location.href).href;
}

/**
 * Opens a PDF from its bytes with nothing able to run: no WebAssembly, no forms or scripts from
 * the file, and no fonts or maps fetched from anywhere but the app itself.
 */
export function openPdf(data: Uint8Array): PDFDocumentLoadingTask {
  return getDocument({
    data,
    enableXfa: false,
    useWasm: false,
    wasmUrl: assetFolder("wasm"),
    cMapUrl: assetFolder("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: assetFolder("standard_fonts"),
    stopAtErrors: false,
  });
}

/** Every page's size at scale 1, read before any is drawn so the pages are laid out once. */
export async function pageSizesOf(document: PDFDocumentProxy): Promise<ReadonlyArray<PageSize>> {
  const count = Math.min(document.numPages, MAX_PAGES);
  const sizes: Array<PageSize> = [];
  for (let number = 1; number <= count; number += 1) {
    const page = await document.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height });
  }
  return sizes;
}

export interface DrawnPage {
  readonly cancel: () => void;
}

/** Draws a page into its canvas within the canvas limits, with its text laid over it to select. */
export function drawPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  textContainer: HTMLDivElement,
  scale: number,
): DrawnPage {
  const viewport = page.getViewport({ scale });
  const pixelRatio = canvasRatio(viewport.width, viewport.height, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.floor(viewport.width * pixelRatio));
  canvas.height = Math.max(1, Math.floor(viewport.height * pixelRatio));
  const render = page.render({
    canvas,
    viewport,
    transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0],
  });
  render.promise.catch(() => undefined);
  textContainer.replaceChildren();
  const textLayer = new TextLayer({
    textContentSource: page.streamTextContent(),
    container: textContainer,
    viewport,
  });
  textLayer.render().catch(() => undefined);
  return {
    cancel: () => {
      render.cancel();
      textLayer.cancel();
    },
  };
}
