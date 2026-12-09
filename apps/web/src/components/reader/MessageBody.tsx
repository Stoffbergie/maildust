import { useAtomValue } from "@effect/atom-react";
import type { MessageBody as MessageBodyContent, ParcelTracking } from "@maildust/contracts";
import { type MessageKind, type MessageLook, messageLook } from "@maildust/shared/messageLook";
import { isQuotedLine } from "@maildust/shared/quotedMail";
import type { MessageRefKey } from "~/state/scopes";
import { CloudDownloadIcon, EllipsisIcon } from "lucide-react";
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";

import { htmlToText } from "~/lib/html";
import { linkDestination } from "~/lib/linkWrappers";
import { isWebLink, openWebLink } from "~/lib/links";
import { cn } from "~/lib/utils";
import { startMessageFromLink } from "~/state/compose";
import {
  type FontCondition,
  type ReadyFont,
  attachStyles,
  framedHtml,
  whenPrepared,
} from "~/state/messageResources";
import { reservePictureSpace } from "~/state/pictureSizes";
import { type FrameFontFace, interfaceFontAtom } from "~/state/interfaceFont";
import { enlargeImage, setHoveredLink } from "~/state/messageView";

import { paintedValue } from "~/state/theme";
import {
  type ColorScheme,
  type PaintedPalette,
  colorSchemeAtom,
  paintedPaletteAtom,
} from "~/state/ui";

import { ICON } from "../ui/icons";
import { Tooltip } from "../ui/tooltip";
import {
  FrameSettlementContext,
  SETTLE_LIMIT_MILLIS,
  frameSettled,
  hideFailedPictures,
  watchSheetArrivals,
  withinLimit,
} from "./frameSettlement";
import { CONTAIN_WIDE_RULES, fitToWidth } from "./frameWidth";
import { linkParcels, splitByParcels } from "./parcelLinks";
import { lookAtPicturesOnNewGround } from "./pictureTone";
import { watchPlainTextSelection, watchQuoteSelection } from "./quoteSelection";
import { type PictureOnNewGround, type ThemePalette, adaptMessageToTheme } from "./themeAdaptation";

/**
 * Nothing runs, and nothing but images, fonts, media and stylesheets loads: a message looks the way
 * its sender made it. The policy is written with the document, so it holds from the first byte.
 */
/**
 * What a message's frame may load: pictures and media from anywhere, style only from inside the
 * frame and fonts only from inside the message. A style sheet or a font from the web is never
 * fetched by the frame, whatever its CSS says; the ones the app holds are given to it directly.
 */
const FRAME_POLICY =
  "default-src 'none'; img-src data: cid: https: http:; media-src data: https: http:; font-src data:; style-src 'unsafe-inline'";
/** Where mail clients put the message being replied to, folded away until asked for. */
const QUOTE_SELECTORS = [
  "blockquote[type=cite]",
  ".gmail_quote",
  ".gmail_extra",
  ".yahoo_quoted",
  ".moz-cite-prefix",
  "#divRplyFwdMsg",
  "#divRplyFwdMsg ~ *",
  "#appendonsend ~ *",
];
const SHOW_QUOTES_CLASS = "maildust-show-quotes";
const MIN_FRAME_HEIGHT = 24;

/**
 * The link an event in the message frame landed on. The frame's nodes belong to its own window,
 * so `instanceof Element` against this window would never match them.
 */
function linkAt(target: EventTarget | null): Element | null {
  if (target === null || !("closest" in target) || typeof target.closest !== "function") {
    return null;
  }
  const link: unknown = target.closest("a");
  return link === null ? null : (link as Element);
}

/**
 * Follows a link from a message: `mailto:` starts a new message, web links open outside the app,
 * at the destination a wrapping service carries inside the link when it reads cleanly.
 */
export function followMessageLink(href: string) {
  const trimmed = href.trim();
  if (/^mailto:/i.test(trimmed)) {
    startMessageFromLink(trimmed);
    return;
  }
  const destination = linkDestination(trimmed);
  if (isWebLink(destination)) openWebLink(destination);
}

function token(name: string): string {
  return paintedValue(name);
}

function colorOf(palette: PaintedPalette, name: string): string {
  return palette[name] ?? token(name);
}

/**
 * Gives a frame the interface's typeface, for mail set in the app's type, and the message's own
 * fonts that are kept, each only where its `@media` and `@supports` conditions hold for the frame
 * as it is written. A face made from bytes
 * is ready the moment it is made, so text set in it is drawn in it from the first paint; a font in
 * the frame's style sheet would load after the frame is shown.
 */
function giveFonts(
  document: Document,
  interfaceFaces: ReadonlyArray<FrameFontFace>,
  messageFonts: ReadonlyArray<ReadyFont>,
) {
  const view = document.defaultView as (Window & typeof globalThis) | null;
  if (view === null) return;
  document.fonts.clear();
  for (const part of interfaceFaces) {
    const face = new view.FontFace(part.family, part.bytes, {
      weight: "100 900",
      unicodeRange: part.unicodeRange,
    });
    document.fonts.add(face);
  }
  const holds = (condition: FontCondition) =>
    condition.kind === "media"
      ? view.matchMedia(condition.text).matches
      : view.CSS.supports(condition.text);
  for (const { spec, bytes } of messageFonts) {
    if (!spec.conditions.every(holds)) continue;
    try {
      const face = new view.FontFace(spec.family, bytes, {
        weight: spec.weight,
        style: spec.style,
        stretch: spec.stretch,
        unicodeRange: spec.unicodeRange,
      });
      document.fonts.add(face);
    } catch {}
  }
}

/**
 * How a message's HTML is set. `theme` writes it in the app's colours, which is how every message
 * is shown: written mail and notices in the app's type too, a designed message in its own type.
 * `asSent` shows a message the way its sender made it, on its own paper, in its own dark variant
 * when it has one and the app is dark; the owner asks for it per conversation.
 */
type Treatment = "theme" | "asSent";

function treatmentOf(switched: boolean): Treatment {
  if (switched) return "asSent";
  return "theme";
}

/** What a message falls back to where it sets nothing itself, as its sender saw it. */
const SENDER_DEFAULTS = {
  paper: "#ffffff",
  text: "#1d1d1f",
  quote: "#6e6e73",
  rule: "rgba(0,0,0,.14)",
};

function themePalette(painted: PaintedPalette, scheme: ColorScheme): ThemePalette {
  return {
    ground: colorOf(painted, "--ground"),
    raised: [colorOf(painted, "--soft"), colorOf(painted, "--chip")],
    hairline: colorOf(painted, "--hairline-strong"),
    text: colorOf(painted, "--fg-body"),
    strong: colorOf(painted, "--fg"),
    soft: colorOf(painted, "--icon"),
    quiet: colorOf(painted, "--secondary"),
    fontFamily: token("--font-sans"),
    isDark: scheme === "dark",
  };
}

/**
 * The colour scheme a frame is in, which the frame's element has to share to stay see-through.
 * A design shown as sent is light, unless it brings its own dark variant and the app is dark.
 */
function frameScheme(treatment: Treatment, look: MessageLook, scheme: ColorScheme): ColorScheme {
  if (treatment === "theme") return scheme;
  return look.hasDarkVariant ? scheme : "light";
}

/**
 * The frame's document. Mail in the app's theme is written with the sender's defaults and re-set
 * in the theme once it is laid out. A design shown as sent keeps its own type and spacing on the
 * paper it was made for.
 */
function frameDocument(
  html: string,
  treatment: Treatment,
  colorScheme: ColorScheme,
  painted: PaintedPalette,
): string {
  const lineBreaksBeforeQuotes = QUOTE_SELECTORS.filter((selector) => !selector.includes("~")).map(
    (selector) => `br:has(+ ${selector})`,
  );
  const hideQuotes = [...QUOTE_SELECTORS, ...lineBreaksBeforeQuotes]
    .map((selector) => `body:not(.${SHOW_QUOTES_CLASS}) ${selector}`)
    .join(",");
  const darkVariant = treatment === "asSent" && colorScheme === "dark";
  const paper = darkVariant ? colorOf(painted, "--soft") : SENDER_DEFAULTS.paper;
  const ground = treatment === "theme" ? "transparent" : paper;
  const text = darkVariant ? colorOf(painted, "--fg-body") : SENDER_DEFAULTS.text;
  const typeface =
    treatment === "theme"
      ? `font:15px/25px ${token("--font-sans")}`
      : 'font:14px/1.4 -apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>
:root{color-scheme:${colorScheme}}
html{margin:0;padding:0;background:${ground};overflow:hidden}
${CONTAIN_WIDE_RULES}
body{margin:0;padding:0;background:transparent;display:flow-root}
${hideQuotes}{display:none!important}
body{${typeface};color:${text};overflow-wrap:break-word;-webkit-font-smoothing:antialiased;font-synthesis:none}
p:first-child{margin-top:0}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:16px 0;padding-left:14px;border-left:2px solid ${SENDER_DEFAULTS.rule};color:${SENDER_DEFAULTS.quote}}
</style></head><body>${html}</body></html>`;
}

/**
 * A style sheet in a message holds up the frame's parser until it has loaded, so the rest of the
 * message is not in the frame yet when it is written. A sheet that does not hold up the parser
 * is waited for apart from it.
 */
function isStillParsing(document: Document): boolean {
  return document.readyState === "loading";
}

function whenParsed(document: Document): Promise<void> {
  if (!isStillParsing(document)) return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
  });
}

/**
 * A font a message carries inside itself is used only if it is ready within a short block, so
 * text never changes font after it is shown: every `@font-face` rule says `font-display:
 * optional`. Fonts from the web are given to the frame as bytes or not at all.
 */
function withOptionalFonts(html: string): string {
  return html
    .replace(/font-display\s*:\s*[a-z-]+\s*;?/gi, "")
    .replace(/@font-face\s*\{/gi, "@font-face{font-display:optional;");
}

/**
 * A design shown as sent keeps the colour of its own page: the block its body became sets the
 * paper behind it, so the frame's rounded edges are the sender's page and not plain white.
 */
function keepSendersPaper(document: Document) {
  const page = document.body?.firstElementChild;
  const view = document.defaultView;
  if (page === null || page === undefined || view === null) return;
  const color = view.getComputedStyle(page).backgroundColor;
  const isOpaque = color !== "transparent" && !/rgba\([^)]*,\s*0\)/.test(color);
  if (isOpaque) document.documentElement.style.background = color;
}

/**
 * Renders a message's HTML in a frame that cannot run scripts or navigate, grown to its content so
 * the reader scrolls as one page. Links never navigate the frame or the app. Quoted earlier
 * messages are folded behind a small toggle.
 *
 * The document is written into the frame and measured before the browser paints, so the message
 * appears at its full size in one frame. A frame loaded from `srcdoc` would paint empty first.
 * The reader keeps a frame out of sight until it has settled: see `FrameSettlementContext`.
 */
const NO_PARCELS: ReadonlyArray<ParcelTracking> = [];

/**
 * Keys pressed inside a message frame belong to the app: after selecting text in a message, R
 * still replies and J still moves on.
 */
function forwardKeys(event: KeyboardEvent) {
  const forwarded = new KeyboardEvent("keydown", {
    key: event.key,
    code: event.code,
    shiftKey: event.shiftKey,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    repeat: event.repeat,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(forwarded);
  if (forwarded.defaultPrevented) event.preventDefault();
}

/** Whether a frame shows no text and no picture, as when folding hid its whole body. */
function showsNothing(frameDocumentNode: Document): boolean {
  const body = frameDocumentNode.body;
  if (body === null) return true;
  if (body.innerText.trim() !== "") return false;
  const media = Array.from(body.querySelectorAll("img, video, svg"));
  return media.every((element) => element.getClientRects().length === 0);
}

export function HtmlFrame({
  html,
  foldQuotes = true,
  parcels = NO_PARCELS,
  quoteAs,
  kind,
  switched = false,
}: {
  readonly html: string;
  readonly foldQuotes?: boolean;
  readonly parcels?: ReadonlyArray<ParcelTracking>;
  /** The message this is, in the reader: text selected in it can be quoted in a reply to it. */
  readonly quoteAs?: MessageRefKey | undefined;
  /** What the message is, when the caller knows better than its HTML: a signature is written. */
  readonly kind?: MessageKind | undefined;
  /** Shows the message the other way from how it would be shown: as sent, or in the theme. */
  readonly switched?: boolean;
}) {
  const scheme = useAtomValue(colorSchemeAtom);
  const painted = useAtomValue(paintedPaletteAtom);
  const settlement = useContext(FrameSettlementContext);
  const look = useMemo(() => messageLook(html), [html]);
  const parcelsKey = JSON.stringify(parcels);
  const parcelsToLink = useMemo(
    () => JSON.parse(parcelsKey) as ReadonlyArray<ParcelTracking>,
    [parcelsKey],
  );
  const shownKind = kind ?? look.kind;
  const treatment = treatmentOf(switched);
  const colorScheme = frameScheme(treatment, look, scheme);
  const [height, setHeight] = useState(MIN_FRAME_HEIGHT);
  const [hasQuotes, setHasQuotes] = useState(false);
  const [quotesShown, setQuotesShown] = useState(!foldQuotes);
  const quotesShownNow = useRef(quotesShown);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const interfaceFont = useAtomValue(interfaceFontAtom);
  const preparing = useMemo(() => whenPrepared(html), [html]);
  const [preparedHtml, setPreparedHtml] = useState<string | null>(null);
  const canWrite = preparing === null || preparedHtml === html;
  const local = useMemo(() => (canWrite ? framedHtml(html) : null), [html, canWrite]);
  const content =
    local === null
      ? null
      : frameDocument(withOptionalFonts(local.html), treatment, colorScheme, painted);

  useEffect(() => {
    if (preparing === null) return;
    let isWaiting = true;
    void preparing.then(() => {
      if (isWaiting) setPreparedHtml(html);
    });
    return () => {
      isWaiting = false;
    };
  }, [preparing, html]);

  useLayoutEffect(() => {
    const frameDocumentNode = frameRef.current?.contentDocument;
    if (frameDocumentNode === null || frameDocumentNode === undefined) return;
    if (content === null || local === null) return settlement.begin();
    const settled = settlement.begin();
    frameDocumentNode.open();
    frameDocumentNode.write(content);
    frameDocumentNode.close();
    attachStyles(frameDocumentNode, local.styles);
    giveFonts(
      frameDocumentNode,
      treatment === "theme" ? interfaceFont.frameFaces : [],
      local.fonts,
    );
    const stopHidingFailures = hideFailedPictures(frameDocumentNode);
    const sheets = watchSheetArrivals(frameDocumentNode);
    const teardown = new AbortController();
    let isCurrent = true;
    let frameRequest = 0;
    let fittedWidth = -1;
    const fitWidth = () => {
      fittedWidth = frameDocumentNode.documentElement.clientWidth;
      fitToWidth(frameDocumentNode, treatment === "theme");
    };
    const measure = () => {
      const root = frameDocumentNode.documentElement;
      const widthChanged = fittedWidth !== -1 && root.clientWidth !== fittedWidth;
      const grewWider = fittedWidth !== -1 && root.scrollWidth > root.clientWidth + 1;
      if (widthChanged || grewWider) fitWidth();
      const body = frameDocumentNode.body;
      const scale = Number(root.dataset.scale ?? "1");
      let contentBottom = root.scrollHeight;
      if (body !== null) {
        const box = body.getBoundingClientRect();
        contentBottom = Math.max(box.bottom, box.top + body.scrollHeight * scale);
      }
      const next = Math.max(MIN_FRAME_HEIGHT, Math.ceil(contentBottom));
      setHeight((current) => (current === next ? current : next));
    };
    const measureNextFrame = () => {
      cancelAnimationFrame(frameRequest);
      frameRequest = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(measureNextFrame);
    observer.observe(frameDocumentNode.documentElement);
    const prepare = () => {
      if (frameDocumentNode.body !== null) observer.observe(frameDocumentNode.body);
      reservePictureSpace(frameDocumentNode);
      let onNewGround: ReadonlyArray<PictureOnNewGround> = [];
      if (treatment === "theme") {
        frameDocumentNode.body?.classList.add(SHOW_QUOTES_CLASS);
        const keepPanels = shownKind === "designed" && scheme === "dark" && look.hasDarkVariant;
        const fonts = shownKind === "designed" ? "stock" : "all";
        onNewGround = adaptMessageToTheme(frameDocumentNode, themePalette(painted, scheme), {
          keepPanels,
          fonts,
        });
      } else {
        keepSendersPaper(frameDocumentNode);
      }
      linkParcels(frameDocumentNode, parcelsToLink);
      frameDocumentNode.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShownNow.current);
      const decidePictures = lookAtPicturesOnNewGround(onNewGround);
      const quotes = frameDocumentNode.querySelector(QUOTE_SELECTORS.join(","));
      setHasQuotes(quotes !== null);
      if (quotes !== null && !quotesShownNow.current && showsNothing(frameDocumentNode)) {
        setQuotesShown(true);
      }
      frameDocumentNode.documentElement.dataset.prepared = "";
      frameDocumentNode.documentElement.style.setProperty("overflow", "hidden", "important");
      fitWidth();
      measure();
      return frameSettled(frameDocumentNode, teardown.signal).then(decidePictures);
    };
    const isFinished = !isStillParsing(frameDocumentNode) && !sheets.isWaiting();
    const arrived = whenParsed(frameDocumentNode).then(() => sheets.all());
    const prepared = isFinished
      ? prepare()
      : withinLimit(Promise.race([arrived, settlement.whenShown()]), SETTLE_LIMIT_MILLIS).then(() =>
          isCurrent ? prepare() : undefined,
        );
    void prepared.then(() => {
      if (isCurrent) {
        fitWidth();
        measure();
      }
      settled();
    });
    const openLink = (event: MouseEvent) => {
      const target = linkAt(event.target);
      if (target === null) return;
      event.preventDefault();
      if (event.type === "auxclick" && event.button !== 1) return;
      followMessageLink(target.getAttribute("href") ?? "");
    };
    frameDocumentNode.addEventListener("click", openLink);
    frameDocumentNode.addEventListener("auxclick", openLink);
    const inReader = quoteAs !== undefined;
    const stopWatching = inReader
      ? watchQuoteSelection(frameDocumentNode, quoteAs)
      : () => undefined;
    const showLink = (event: MouseEvent) => {
      setHoveredLink(linkAt(event.target)?.getAttribute("href") ?? null);
    };
    const hideLink = () => setHoveredLink(null);
    const openImage = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.tagName !== "IMG" || linkAt(target) !== null) return;
      const source = (target as HTMLImageElement).currentSrc;
      if (source !== "") enlargeImage(source);
    };
    if (inReader) {
      frameDocumentNode.addEventListener("keydown", forwardKeys);
      frameDocumentNode.addEventListener("mouseover", showLink);
      frameDocumentNode.addEventListener("mouseleave", hideLink);
      frameDocumentNode.addEventListener("click", openImage);
    }
    return () => {
      isCurrent = false;
      teardown.abort();
      sheets.stop();
      stopHidingFailures();
      settled();
      stopWatching();
      hideLink();
      frameDocumentNode.removeEventListener("keydown", forwardKeys);
      frameDocumentNode.removeEventListener("mouseover", showLink);
      frameDocumentNode.removeEventListener("mouseleave", hideLink);
      frameDocumentNode.removeEventListener("click", openImage);
      cancelAnimationFrame(frameRequest);
      observer.disconnect();
      frameDocumentNode.removeEventListener("click", openLink);
      frameDocumentNode.removeEventListener("auxclick", openLink);
    };
  }, [
    content,
    local,
    interfaceFont,
    treatment,
    shownKind,
    look,
    scheme,
    painted,
    settlement,
    frameRef,
    quotesShownNow,
    parcelsToLink,
    quoteAs,
  ]);

  useLayoutEffect(() => {
    quotesShownNow.current = quotesShown;
    const frameDocumentNode = frameRef.current?.contentDocument;
    frameDocumentNode?.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShown);
    if (frameDocumentNode?.documentElement.dataset.prepared !== undefined) {
      fitToWidth(frameDocumentNode, treatment === "theme");
    }
  }, [quotesShown, quotesShownNow, frameRef, treatment]);

  const asSent = treatment === "asSent";
  return (
    <div data-body="html" data-look={treatment} data-kind={shownKind}>
      <iframe
        ref={frameRef}
        title="Message"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className={cn("block w-full border-0", asSent && "rounded-row ring-1 ring-hairline")}
        style={{ height, colorScheme }}
      />
      {hasQuotes ? (
        <QuoteToggle shown={quotesShown} onToggle={() => setQuotesShown(!quotesShown)} />
      ) : null}
    </div>
  );
}

function QuoteToggle({
  shown,
  onToggle,
}: {
  readonly shown: boolean;
  readonly onToggle: () => void;
}) {
  const label = shown ? "Hide quoted text" : "Show quoted text";
  return (
    <Tooltip label={label} side="top">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={shown}
        aria-label={label}
        className="relative mt-4 flex h-5 w-8.5 items-center justify-center rounded-full border border-pill-border text-icon transition-[scale,color] duration-120 ease-(--ease-out-quick) before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] hover:text-fg active:[scale:var(--motion-press-icon-scale)]"
        data-quote-toggle=""
      >
        <EllipsisIcon size={14} strokeWidth={2.2} />
      </button>
    </Tooltip>
  );
}

const LINK_PATTERN = /(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+)/g;

function MessageLink({ href, children }: { readonly href: string; readonly children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-fg underline decoration-secondary"
      onMouseEnter={() => setHoveredLink(href)}
      onMouseLeave={() => setHoveredLink(null)}
      onClick={(event) => {
        event.preventDefault();
        followMessageLink(href);
      }}
      onAuxClick={(event) => {
        event.preventDefault();
        if (event.button === 1) followMessageLink(href);
      }}
    >
      {children}
    </a>
  );
}

function withParcelLinks(
  text: string,
  parcels: ReadonlyArray<ParcelTracking>,
  keyPrefix: number,
): React.ReactNode[] {
  return splitByParcels(text, parcels).map((piece) =>
    piece.url === null ? (
      piece.text
    ) : (
      <MessageLink key={`${keyPrefix}-${piece.start}`} href={piece.url}>
        {piece.text}
      </MessageLink>
    ),
  );
}

function linkify(line: string, parcels: ReadonlyArray<ParcelTracking>): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  for (const match of line.matchAll(LINK_PATTERN)) {
    const index = match.index;
    if (index > lastIndex)
      parts.push(...withParcelLinks(line.slice(lastIndex, index), parcels, index));
    const href = match[0].replace(/[).,;:]+$/, "");
    parts.push(
      <MessageLink key={index} href={href}>
        {href}
      </MessageLink>,
    );
    lastIndex = index + href.length;
  }
  if (lastIndex < line.length) parts.push(...withParcelLinks(line.slice(lastIndex), parcels, -1));
  return parts;
}

interface TextBlock {
  readonly quoted: boolean;
  readonly text: string;
  readonly start: number;
}

function textBlocks(text: string): ReadonlyArray<TextBlock> {
  const blocks: Array<TextBlock> = [];
  text.split("\n").forEach((line, lineNumber) => {
    const quoted = line.startsWith(">");
    const content = quoted ? line.replace(/^>\s?/, "") : line;
    const last = blocks.at(-1);
    if (last !== undefined && last.quoted === quoted) {
      blocks[blocks.length - 1] = { ...last, text: `${last.text}\n${content}` };
      return;
    }
    blocks.push({ quoted, text: content, start: lineNumber });
  });
  return blocks;
}

/** A stretch of plain text: the writer's own lines, or a quoted run that can fold away. */
interface TextPart {
  readonly quoted: boolean;
  readonly text: string;
  /** The line it starts on, which names it. */
  readonly start: number;
}

const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/;
const TRAILING_BLANK_LINES = /(?:\n[ \t]*)+$/;

/** The writer's own lines without blank lines at the end, or at the start of the message. */
function trimBlankLines(text: string, startsMessage: boolean): string {
  const withoutTrailing = text.replace(TRAILING_BLANK_LINES, "");
  if (!startsMessage) return withoutTrailing;
  return withoutTrailing.replace(LEADING_BLANK_LINES, "");
}

/**
 * Splits plain text into the writer's own lines and quoted runs, each run with the attribution
 * line directly above it, so only the quotes fold away and anything written between or after them
 * stays. Text with nothing of its own is not split: folding would hide all of it.
 */
function splitQuoted(text: string): ReadonlyArray<TextPart> {
  const lines = text.split("\n");
  const quotedLines = lines.map((_line, index) => isQuotedLine(lines, index));
  const parts: Array<{ quoted: boolean; lines: Array<string>; start: number }> = [];
  lines.forEach((line, index) => {
    const quoted = quotedLines[index] ?? false;
    const last = parts.at(-1);
    if (last !== undefined && last.quoted === quoted) last.lines.push(line);
    else parts.push({ quoted, lines: [line], start: index });
  });
  const textParts: Array<TextPart> = parts
    .map((part) => ({
      quoted: part.quoted,
      text: part.quoted
        ? part.lines.join("\n")
        : trimBlankLines(part.lines.join("\n"), part.start === 0),
      start: part.start,
    }))
    .filter((part) => part.quoted || part.text.trim() !== "");
  const hasOwnText = textParts.some((part) => !part.quoted);
  if (!hasOwnText) return [{ quoted: false, text, start: 0 }];
  return textParts;
}

function TextBlocks({
  text,
  parcels,
}: {
  readonly text: string;
  readonly parcels: ReadonlyArray<ParcelTracking>;
}) {
  return textBlocks(text).map((block) =>
    block.quoted ? (
      <blockquote
        key={block.start}
        className="my-4 border-hairline-strong border-l-2 pl-3.5 text-secondary"
      >
        {linkify(block.text, parcels)}
      </blockquote>
    ) : (
      <span key={block.start}>
        {linkify(block.text, parcels)}
        {"\n"}
      </span>
    ),
  );
}

function PlainText({
  text,
  parcels,
  quoteAs,
}: {
  readonly text: string;
  readonly parcels: ReadonlyArray<ParcelTracking>;
  readonly quoteAs: MessageRefKey;
}) {
  const parts = splitQuoted(text);
  const firstQuoted = parts.findIndex((part) => part.quoted);
  const [shown, setShown] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (container.current === null) return;
    return watchPlainTextSelection(container.current, quoteAs);
  }, [container, quoteAs]);
  return (
    <div
      ref={container}
      className="select-text whitespace-pre-wrap break-words text-body text-fg-body"
      data-body="text"
    >
      {parts.map((part, index) => {
        if (!part.quoted) return <TextBlocks key={part.start} text={part.text} parcels={parcels} />;
        return (
          <Fragment key={part.start}>
            {index === firstQuoted ? (
              <QuoteToggle shown={shown} onToggle={() => setShown(!shown)} />
            ) : null}
            {shown ? <TextBlocks text={part.text} parcels={parcels} /> : null}
          </Fragment>
        );
      })}
    </div>
  );
}

export function MessageBody({
  body,
  parcels = NO_PARCELS,
  plain = false,
  switched = false,
  message,
}: {
  readonly body: MessageBodyContent;
  /** The message the body belongs to. */
  readonly message: MessageRefKey;
  readonly parcels?: ReadonlyArray<ParcelTracking> | undefined;
  /** Clean reading: the mail as plain text in the app's own type, whatever its design. */
  readonly plain?: boolean;
  /** Shows the message the other way from how it would be shown: as sent, or in the theme. */
  readonly switched?: boolean;
}) {
  if (!body.isDownloaded) {
    return (
      <p className="flex items-center gap-2 text-body text-secondary" data-body="not-downloaded">
        <CloudDownloadIcon {...ICON} className="shrink-0" aria-hidden="true" />
        Apple Mail hasn't downloaded this message yet. It appears here as soon as Mail has it.
      </p>
    );
  }
  if (plain) {
    const text = body.text ?? (body.html === null ? "" : htmlToText(body.html));
    if (text.trim() !== "") return <PlainText text={text} parcels={parcels} quoteAs={message} />;
  }
  if (body.html !== null && body.html.trim() !== "") {
    return <HtmlFrame html={body.html} parcels={parcels} quoteAs={message} switched={switched} />;
  }
  if (body.text !== null && body.text.trim() !== "") {
    return <PlainText text={body.text} parcels={parcels} quoteAs={message} />;
  }
  return (
    <p className="text-body text-secondary" data-body="empty">
      This message has no text.
    </p>
  );
}
