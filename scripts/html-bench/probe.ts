/** What the probe saw from asking for a conversation to three seconds after it became visible. */
export interface ProbeResult {
  readonly conversationId: string;
  readonly askAt: number | null;
  readonly visibleAt: number | null;
  readonly messageId: string | null;
  readonly look: string | null;
  readonly bodyKind: string | null;
  /** Whether the conversation was prepared out of sight when it was asked for. */
  readonly preparedAtAsk?: string;
  readonly threadSize: number;
  readonly newestOnTop: boolean;
  readonly pendingAtVisible: {
    readonly images: number;
    readonly imagesInView: number;
    readonly fonts: ReadonlyArray<string>;
    readonly stylesheets: number;
  };
  readonly events: ReadonlyArray<{
    readonly kind: string;
    readonly at: number;
    readonly detail: string;
  }>;
  readonly frameHeights: ReadonlyArray<{
    readonly at: number;
    readonly height: number;
    readonly frame: number;
  }>;
  readonly shifts: ReadonlyArray<{
    readonly at: number;
    readonly value: number;
    readonly where: string;
  }>;
}

/**
 * Runs in the app's page before anything else. The benchmark arms it with the conversation it is
 * about to open; it notes when the user asked, when the newest message's body is first painted,
 * and everything that changes in that message for three seconds after.
 */
export function installProbe() {
  interface Armed {
    conversationId: string;
    askAt: number | null;
    visibleAt: number | null;
    messageId: string | null;
    look: string | null;
    bodyKind: string | null;
    preparedAtAsk: string;
    threadSize: number;
    newestOnTop: boolean;
    pendingAtVisible: {
      images: number;
      imagesInView: number;
      fonts: string[];
      stylesheets: number;
    };
    events: Array<{ kind: string; at: number; detail: string }>;
    frameHeights: Array<{ at: number; height: number; frame: number }>;
    frameCount: number;
    shifts: Array<{ at: number; value: number; where: string }>;
    cleanups: Array<() => void>;
  }
  const holder: { armed: Armed | null } = { armed: null };
  const newestOf = (conversation: Element) => {
    const open = [...conversation.querySelectorAll("article[data-message-card=open]")];
    const byNumber = (article: Element) => Number(article.getAttribute("data-message-id") ?? 0);
    return open.toSorted((left, right) => byNumber(right) - byNumber(left))[0];
  };
  const since = (armed: Armed) => performance.now() - (armed.visibleAt ?? performance.now());

  const noteAsk = (event: Event) => {
    const armed = holder.armed;
    if (armed !== null && armed.askAt === null) armed.askAt = event.timeStamp;
  };
  document.addEventListener("pointerdown", noteAsk, true);
  document.addEventListener("keydown", noteAsk, true);

  const topShifts = new PerformanceObserver((list) => {
    const armed = holder.armed;
    if (armed === null || armed.visibleAt === null) return;
    for (const entry of list.getEntries()) {
      const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
      if (entry.startTime >= armed.visibleAt) {
        armed.shifts.push({
          at: entry.startTime - armed.visibleAt,
          value: shift.value,
          where: "app",
        });
      }
    }
  });
  topShifts.observe({ type: "layout-shift", buffered: false });

  const watchFrame = (armed: Armed, frame: HTMLIFrameElement) => {
    const frameDocument = frame.contentDocument;
    const frameWindow = frame.contentWindow as (Window & typeof globalThis) | null;
    if (frameDocument === null || frameWindow === null) return;
    const frameTop = frame.getBoundingClientRect().top;
    const viewHeight = window.innerHeight;
    const images = [...frameDocument.images].filter((image) => !image.complete);
    const inView = images.filter((image) => {
      const box = image.getBoundingClientRect();
      return frameTop + box.top < viewHeight && box.width * box.height > 4;
    });
    const loadingFonts: string[] = [];
    frameDocument.fonts.forEach((face) => {
      if (face.status === "loading") loadingFonts.push(`${face.family} ${face.weight}`);
    });
    const stylesheets = [
      ...frameDocument.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]"),
    ].filter((link) => link.sheet === null).length;
    const pending = armed.pendingAtVisible;
    armed.pendingAtVisible = {
      images: pending.images + images.length,
      imagesInView: pending.imagesInView + inView.length,
      fonts: [...pending.fonts, ...loadingFonts],
      stylesheets: pending.stylesheets + stylesheets,
    };
    const frameIndex = armed.frameCount;
    armed.frameCount += 1;
    let lastHeight = frame.getBoundingClientRect().height;
    armed.frameHeights.push({ at: 0, height: lastHeight, frame: frameIndex });
    const resize = new ResizeObserver(() => {
      const height = frame.getBoundingClientRect().height;
      if (height === lastHeight) return;
      lastHeight = height;
      armed.frameHeights.push({ at: since(armed), height, frame: frameIndex });
    });
    resize.observe(frame);
    const onLoad = (event: Event) => {
      const target = event.target as Element | null;
      if (target === null || target.tagName === undefined) return;
      const source = target.getAttribute("src") ?? target.getAttribute("href") ?? "";
      const host = /^https?:\/\/([^/]+)/.exec(source)?.[1] ?? source.slice(0, 20);
      armed.events.push({
        kind: `load:${target.tagName.toLowerCase()}`,
        at: since(armed),
        detail: host,
      });
    };
    frameDocument.addEventListener("load", onLoad, true);
    const onFonts = (event: Event) => {
      const faces = (event as Event & { fontfaces: ReadonlyArray<FontFace> }).fontfaces;
      armed.events.push({
        kind: "font",
        at: since(armed),
        detail: faces.map((face) => `${face.family} ${face.weight}`).join(", "),
      });
    };
    frameDocument.fonts.addEventListener("loadingdone", onFonts);
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target as Element;
        const detail =
          record.type === "attributes"
            ? `${target.tagName?.toLowerCase() ?? "?"}[${record.attributeName ?? ""}]`
            : `${record.type} ${target.nodeName?.toLowerCase() ?? "?"}`;
        armed.events.push({ kind: "mutation", at: since(armed), detail });
      }
    });
    mutations.observe(frameDocument, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    let frameShifts: PerformanceObserver | null = null;
    try {
      frameShifts = new frameWindow.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { value: number };
          armed.shifts.push({ at: since(armed), value: shift.value, where: "frame" });
        }
      });
      frameShifts.observe({ type: "layout-shift", buffered: false });
    } catch {}
    armed.cleanups.push(() => {
      resize.disconnect();
      mutations.disconnect();
      frameShifts?.disconnect();
      frameDocument.removeEventListener("load", onLoad, true);
      frameDocument.fonts.removeEventListener("loadingdone", onFonts);
    });
  };

  const check = () => {
    const armed = holder.armed;
    if (armed === null || armed.visibleAt !== null || armed.messageId !== null) return;
    const conversation = document.querySelector(
      `[data-reader-scroll] [data-conversation="${CSS.escape(armed.conversationId)}"]`,
    );
    if (conversation === null) return;
    if (!conversation.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
    const newest = newestOf(conversation);
    const body = newest?.querySelector("[data-body]");
    if (newest === undefined || body === null || body === undefined) return;
    armed.messageId = newest.getAttribute("data-message-id");
    armed.threadSize = conversation.querySelectorAll("[data-message-card]").length;
    armed.newestOnTop = conversation.querySelector("[data-message-card]") === newest;
    armed.bodyKind = body.getAttribute("data-body");
    armed.look = body.getAttribute("data-look") ?? body.getAttribute("data-treatment");
    requestAnimationFrame(() => {
      armed.visibleAt = performance.now();
      for (const frame of conversation.querySelectorAll("article iframe")) {
        watchFrame(armed, frame as HTMLIFrameElement);
      }
      const signal = (window as unknown as { benchVisible?: () => void }).benchVisible;
      signal?.();
    });
  };
  new MutationObserver(check).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "data-conversation",
      "data-body",
      "data-look",
      "data-treatment",
      "data-staged",
      "class",
      "style",
    ],
  });

  const bench = {
    arm(conversationId: string) {
      for (const cleanup of holder.armed?.cleanups ?? []) cleanup();
      const preparedLayer = document
        .querySelector(`[data-reader-scroll] [data-conversation="${CSS.escape(conversationId)}"]`)
        ?.closest("[data-reader-scroll]");
      const preparedAtAsk =
        preparedLayer === null || preparedLayer === undefined
          ? "none"
          : preparedLayer.hasAttribute("data-settled")
            ? "settled"
            : "preparing";
      holder.armed = {
        conversationId,
        askAt: null,
        visibleAt: null,
        messageId: null,
        look: null,
        bodyKind: null,
        preparedAtAsk,
        threadSize: 0,
        newestOnTop: true,
        pendingAtVisible: { images: 0, imagesInView: 0, fonts: [], stylesheets: 0 },
        events: [],
        frameHeights: [],
        frameCount: 0,
        shifts: [],
        cleanups: [],
      };
      check();
    },
    isVisible() {
      return holder.armed?.visibleAt !== null && holder.armed?.visibleAt !== undefined;
    },
    result() {
      const armed = holder.armed;
      if (armed === null) return null;
      const { cleanups: _cleanups, ...rest } = armed;
      return rest;
    },
    /** Where the open message's frame and header are on screen, and its animated pictures. */
    regions() {
      const armed = holder.armed;
      if (armed === null) return null;
      const conversation = document.querySelector(
        `[data-reader-scroll] [data-conversation="${CSS.escape(armed.conversationId)}"]`,
      );
      const scroller = conversation?.closest("[data-reader-scroll]") ?? null;
      const newest = conversation === null ? undefined : newestOf(conversation);
      const pane = scroller?.getBoundingClientRect();
      if (newest === undefined || pane === undefined) return null;
      const frame = newest.querySelector("iframe");
      const body = newest.querySelector("[data-body]")?.getBoundingClientRect() ?? null;
      const frameBox = frame?.getBoundingClientRect() ?? null;
      const moving: Array<{ x: number; y: number; width: number; height: number }> = [];
      const frameDocument = frame?.contentDocument ?? null;
      if (frameDocument !== null && frameBox !== null) {
        for (const element of frameDocument.querySelectorAll("img, video")) {
          const source = element.getAttribute("src") ?? "";
          const animated =
            element.tagName === "VIDEO" || /\.gif(\?|#|$)|^data:image\/(gif|webp)/i.test(source);
          if (!animated) continue;
          const box = element.getBoundingClientRect();
          moving.push({
            x: frameBox.left + box.left,
            y: frameBox.top + box.top,
            width: box.width,
            height: box.height,
          });
        }
      }
      const toPlain = (box: DOMRect) => ({
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
      });
      const pictures: Array<{ x: number; y: number; width: number; height: number }> = [];
      if (frameDocument !== null && frameBox !== null) {
        const view = frameDocument.defaultView;
        const elements = [...frameDocument.querySelectorAll("img, video, *")].slice(0, 3_000);
        for (const element of elements) {
          const isPicture = element.tagName === "IMG" || element.tagName === "VIDEO";
          const hasBackground =
            !isPicture &&
            view !== null &&
            view.getComputedStyle(element).backgroundImage.includes("url(");
          if (!isPicture && !hasBackground) continue;
          const box = element.getBoundingClientRect();
          if (frameBox.top + box.top > window.innerHeight || box.width * box.height === 0) continue;
          pictures.push({
            x: frameBox.left + box.left,
            y: frameBox.top + box.top,
            width: box.width,
            height: box.height,
          });
        }
      }
      return {
        pane: toPlain(pane),
        body: body === null ? null : toPlain(body),
        moving,
        pictures,
        viewHeight: window.innerHeight,
      };
    },
  };
  (window as unknown as { mailbridgeBench: typeof bench }).mailbridgeBench = bench;
}
