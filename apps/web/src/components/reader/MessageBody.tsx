import { useAtomValue } from "@effect/atom-react";
import hankenLatinExtended from "@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-ext-wght-normal.woff2?inline";
import hankenLatin from "@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2?inline";
import type { MessageBody as MessageBodyContent, ParcelTracking } from "@mailbridge/contracts";
import type { MessageRefKey } from "~/state/scopes";
import { CloudDownloadIcon, EllipsisIcon } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { htmlToText, isDesignedHtml } from "~/lib/html";
import { isWebLink, openWebLink } from "~/lib/links";
import { cn } from "~/lib/utils";
import { startMessageFromLink } from "~/state/compose";
import { reservePictureSpace } from "~/state/pictureSizes";
import { enlargeImage, setHoveredLink } from "~/state/messageView";

import { type ColorScheme, colorSchemeAtom } from "~/state/ui";

import { ICON } from "../ui/icons";
import { linkParcels, splitByParcels } from "./parcelLinks";
import { fitPicturesToGround } from "./pictureTone";
import { watchPlainTextSelection, watchQuoteSelection } from "./quoteSelection";
import { type ThemePalette, adaptMessageToTheme } from "./themeAdaptation";

/**
 * Nothing runs, and nothing but images, fonts, media and stylesheets loads: a message looks the way
 * its sender made it. The policy is written with the document, so it holds from the first byte.
 */
const FRAME_POLICY =
  "default-src 'none'; img-src data: cid: https: http:; media-src data: https: http:; font-src data: https: http:; style-src 'unsafe-inline' https: http:";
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
const SHOW_QUOTES_CLASS = "mailbridge-show-quotes";
/** A message that brings its own dark variant, the way mail clients are told about one. */
const DARK_VARIANT_MARKER = /prefers-color-scheme\s*:\s*dark/i;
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

/** Follows a link from a message: `mailto:` starts a new message, web links open outside the app. */
export function followMessageLink(href: string) {
  if (/^mailto:/i.test(href)) {
    startMessageFromLink(href);
    return;
  }
  if (isWebLink(href)) openWebLink(href);
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

const FRAME_FONT_FACES = `@font-face{font-family:"Hanken Grotesk";font-style:normal;font-weight:100 900;font-display:block;src:url(${hankenLatin}) format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}@font-face{font-family:"Hanken Grotesk";font-style:normal;font-weight:100 900;font-display:block;src:url(${hankenLatinExtended}) format("woff2");unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}`;

/**
 * How a message's HTML is set. One that sets no colours of its own is `themed`: written in the
 * app's type and colours. One its sender designed is `adapted`, re-set in the app's theme, or
 * `original` when the user asked to see it exactly as it was sent.
 */
type FrameLook = "themed" | "adapted" | "original";

function lookOf(html: string, showOriginal: boolean): FrameLook {
  if (!isDesignedHtml(html)) return "themed";
  return showOriginal ? "original" : "adapted";
}

/** What a designed message falls back to where it sets nothing itself: black on white. */
const SENDER_DEFAULTS = {
  text: "#1d1d1f",
  strong: "#000",
  quote: "#6e6e73",
  rule: "rgba(0,0,0,.14)",
};

function themePalette(scheme: ColorScheme): ThemePalette {
  return {
    ground: token("--ground"),
    raised: [token("--soft"), token("--chip")],
    hairline: token("--hairline-strong"),
    text: token("--fg-body"),
    strong: token("--fg"),
    soft: token("--icon"),
    quiet: token("--secondary"),
    fontFamily: '"Hanken Grotesk", system-ui, sans-serif',
    isDark: scheme === "dark",
  };
}

/** The colour scheme a frame is in, which the frame's element has to share to stay see-through. */
function frameScheme(look: FrameLook, scheme: ColorScheme): ColorScheme {
  return look === "original" ? "light" : scheme;
}

/**
 * The frame's document. A themed message is written in the app's colours. A designed one is
 * written with the sender's defaults, to be re-set in the theme once it is laid out, or left as
 * sent on a paper ground.
 */
function frameDocument(html: string, scheme: ColorScheme, look: FrameLook): string {
  const themed = look === "themed";
  const text = themed ? token("--fg-body") : SENDER_DEFAULTS.text;
  const strong = themed ? token("--fg") : SENDER_DEFAULTS.strong;
  const quote = themed ? token("--secondary") : SENDER_DEFAULTS.quote;
  const rule = themed ? token("--hairline-strong") : SENDER_DEFAULTS.rule;
  const colorScheme = frameScheme(look, scheme);
  const ground = look === "original" ? token("--paper") : "transparent";
  const lineBreaksBeforeQuotes = QUOTE_SELECTORS.filter((selector) => !selector.includes("~")).map(
    (selector) => `br:has(+ ${selector})`,
  );
  const hideQuotes = [...QUOTE_SELECTORS, ...lineBreaksBeforeQuotes]
    .map((selector) => `body:not(.${SHOW_QUOTES_CLASS}) ${selector}`)
    .join(",");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>
${FRAME_FONT_FACES}
:root{color-scheme:${colorScheme}}
html{margin:0;padding:0;background:${ground}}
body{margin:0;padding:0;background:transparent}
${hideQuotes}{display:none!important}
body{font:15px/25px "Hanken Grotesk",system-ui,sans-serif;color:${text};overflow-wrap:anywhere;-webkit-font-smoothing:antialiased;font-synthesis:none}
${themed ? `b,strong{color:${strong};font-weight:600}a{color:${strong};text-decoration-color:${quote};text-underline-offset:.18em}p{margin:0 0 16px}p:last-child{margin-bottom:0}` : "p:first-child{margin-top:0}"}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:16px 0;padding-left:14px;border-left:2px solid ${rule};color:${quote}}
</style></head><body>${html}</body></html>`;
}

/**
 * Renders a message's HTML in a frame that cannot run scripts or navigate, grown to its content so
 * the reader scrolls as one page. Links never navigate the frame or the app. Quoted earlier
 * messages are folded behind a small toggle.
 *
 * The document is written into the frame and measured before the browser paints, so the message
 * appears at its full size in one frame. A frame loaded from `srcdoc` would paint empty first.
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
  showOriginal = false,
}: {
  readonly html: string;
  readonly foldQuotes?: boolean;
  readonly parcels?: ReadonlyArray<ParcelTracking>;
  /** A message in the reader: its selection can be quoted and its keys reach the app. */
  /** The message this is, in the reader: text selected in it can be quoted in a reply to it. */
  readonly quoteAs?: MessageRefKey | undefined;
  /** Shows a designed message exactly as it was sent, on paper, and not re-set in the theme. */
  readonly showOriginal?: boolean;
}) {
  const scheme = useAtomValue(colorSchemeAtom);
  const look = lookOf(html, showOriginal);
  const [height, setHeight] = useState(MIN_FRAME_HEIGHT);
  const [hasQuotes, setHasQuotes] = useState(false);
  const [quotesShown, setQuotesShown] = useState(!foldQuotes);
  const quotesShownNow = useRef(quotesShown);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const content = frameDocument(html, scheme, look);

  useLayoutEffect(() => {
    const frameDocumentNode = frameRef.current?.contentDocument;
    if (frameDocumentNode === null || frameDocumentNode === undefined) return;
    frameDocumentNode.open();
    frameDocumentNode.write(content);
    frameDocumentNode.close();
    reservePictureSpace(frameDocumentNode);
    if (look === "adapted") {
      frameDocumentNode.body?.classList.add(SHOW_QUOTES_CLASS);
      const keepPanels = scheme === "dark" && DARK_VARIANT_MARKER.test(content);
      fitPicturesToGround(
        adaptMessageToTheme(frameDocumentNode, themePalette(scheme), { keepPanels }),
      );
    }
    linkParcels(frameDocumentNode, parcels);
    frameDocumentNode.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShownNow.current);
    const quotes = frameDocumentNode.querySelector(QUOTE_SELECTORS.join(","));
    const markQuotes = () => setHasQuotes(quotes !== null);
    markQuotes();
    if (quotes !== null && !quotesShownNow.current && showsNothing(frameDocumentNode)) {
      setQuotesShown(true);
    }
    let frameRequest = 0;
    const measure = () => {
      const next = Math.max(
        MIN_FRAME_HEIGHT,
        Math.ceil(
          frameDocumentNode.body?.scrollHeight ?? frameDocumentNode.documentElement.scrollHeight,
        ),
      );
      setHeight((current) => (current === next ? current : next));
    };
    const measureNextFrame = () => {
      cancelAnimationFrame(frameRequest);
      frameRequest = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(measureNextFrame);
    observer.observe(frameDocumentNode.documentElement);
    if (frameDocumentNode.body !== null) observer.observe(frameDocumentNode.body);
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
    measure();
    return () => {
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
  }, [content, look, scheme, frameRef, quotesShownNow, parcels, quoteAs]);

  useLayoutEffect(() => {
    quotesShownNow.current = quotesShown;
    frameRef.current?.contentDocument?.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShown);
  }, [quotesShown, quotesShownNow, frameRef]);

  return (
    <div data-body="html" data-look={look}>
      <iframe
        ref={frameRef}
        title="Message"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className={cn("block w-full border-0", look === "original" && "rounded-row")}
        style={{ height, colorScheme: frameScheme(look, scheme) }}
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
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={shown}
      aria-label={shown ? "Hide quoted text" : "Show quoted text"}
      title={shown ? "Hide quoted text" : "Show quoted text"}
      className="mt-4 flex h-5 w-8.5 items-center justify-center rounded-full border border-pill-border text-icon hover:text-fg"
      data-quote-toggle=""
    >
      <EllipsisIcon size={14} strokeWidth={2.2} />
    </button>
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

const QUOTE_HEADER = /^(On .+ wrote:|-+ ?Original Message ?-+|From: .+)$/;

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
  const quotedLines = lines.map(
    (line, index) =>
      line.startsWith(">") ||
      (QUOTE_HEADER.test(line.trim()) && (lines[index + 1] ?? "").startsWith(">")),
  );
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
  showOriginal = false,
  message,
}: {
  readonly body: MessageBodyContent;
  /** The message the body belongs to. */
  readonly message: MessageRefKey;
  readonly parcels?: ReadonlyArray<ParcelTracking> | undefined;
  /** Clean reading: the mail as plain text in the app's own type, whatever its design. */
  readonly plain?: boolean;
  /** A designed message exactly as it was sent, not re-set in the theme. */
  readonly showOriginal?: boolean;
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
    return (
      <HtmlFrame html={body.html} parcels={parcels} quoteAs={message} showOriginal={showOriginal} />
    );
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
