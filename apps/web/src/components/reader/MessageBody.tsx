import { useAtomValue } from "@effect/atom-react";
import type { MessageBody as MessageBodyContent } from "@mailbridge/contracts";
import { CloudDownloadIcon, EllipsisIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { isWebLink, openWebLink } from "~/lib/links";
import { cn } from "~/lib/utils";
import { startMessageFromLink } from "~/state/compose";
import { type ColorScheme, colorSchemeAtom } from "~/state/ui";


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
const DESIGNED_MARKERS = /bgcolor\s*=|background(-color)?\s*:|[^-]color\s*:/i;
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

function frameDocument(html: string, scheme: ColorScheme, designed: boolean): string {
  const themed = scheme === "dark" && !designed;
  const text = themed ? "#e6e6e9" : "#1d1d1f";
  const link = themed ? "#6cb2ff" : "#0a66d6";
  const quote = themed ? "#a1a1aa" : "#6e6e73";
  const rule = themed ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.14)";
  const hideQuotes = QUOTE_SELECTORS.map((selector) => `body:not(.${SHOW_QUOTES_CLASS}) ${selector}`).join(",");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>
:root{color-scheme:${themed ? "dark" : "light"}}
html,body{margin:0;padding:0;background:transparent}
${hideQuotes}{display:none!important}
body{font:14.5px/1.6 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;color:${text};overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
a{color:${link}}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:.6em 0 .6em .2em;padding-left:.9em;border-left:2px solid ${rule};color:${quote}}
p:first-child{margin-top:0}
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
export function HtmlFrame({ html, foldQuotes = true }: { readonly html: string; readonly foldQuotes?: boolean }) {
  const scheme = useAtomValue(colorSchemeAtom);
  const designed = DESIGNED_MARKERS.test(html);
  const [height, setHeight] = useState(MIN_FRAME_HEIGHT);
  const [hasQuotes, setHasQuotes] = useState(false);
  const [quotesShown, setQuotesShown] = useState(!foldQuotes);
  const quotesShownNow = useRef(quotesShown);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const content = frameDocument(html, scheme, designed);

  useLayoutEffect(() => {
    const frameDocumentNode = frameRef.current?.contentDocument;
    if (frameDocumentNode === null || frameDocumentNode === undefined) return;
    frameDocumentNode.open();
    frameDocumentNode.write(content);
    frameDocumentNode.close();
    frameDocumentNode.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShownNow.current);
    const quotes = frameDocumentNode.querySelector(QUOTE_SELECTORS.join(","));
    const markQuotes = () => setHasQuotes(quotes !== null);
    markQuotes();
    let frameRequest = 0;
    const measure = () => {
      const next = Math.max(
        MIN_FRAME_HEIGHT,
        Math.ceil(frameDocumentNode.documentElement.scrollHeight),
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
    measure();
    return () => {
      cancelAnimationFrame(frameRequest);
      observer.disconnect();
      frameDocumentNode.removeEventListener("click", openLink);
      frameDocumentNode.removeEventListener("auxclick", openLink);
    };
  }, [content, frameRef, quotesShownNow]);

  useLayoutEffect(() => {
    quotesShownNow.current = quotesShown;
    frameRef.current?.contentDocument?.body?.classList.toggle(SHOW_QUOTES_CLASS, quotesShown);
  }, [quotesShown, quotesShownNow, frameRef]);

  return (
    <div
      className={cn(designed && scheme === "dark" && "rounded-lg bg-paper p-4")}
      data-body="html"
      data-designed={designed || undefined}
    >
      <iframe
        ref={frameRef}
        title="Message"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height }}
      />
      {hasQuotes ? <QuoteToggle shown={quotesShown} onToggle={() => setQuotesShown(!quotesShown)} /> : null}
    </div>
  );
}

function QuoteToggle({ shown, onToggle }: { readonly shown: boolean; readonly onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={shown}
      aria-label={shown ? "Hide quoted text" : "Show quoted text"}
      title={shown ? "Hide quoted text" : "Show quoted text"}
      className="mt-2 flex h-5 items-center rounded-md bg-key px-2 text-muted-foreground hover:text-foreground"
      data-quote-toggle=""
    >
      <EllipsisIcon className="size-4" />
    </button>
  );
}

const LINK_PATTERN = /(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+)/g;

function linkify(line: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  for (const match of line.matchAll(LINK_PATTERN)) {
    const index = match.index;
    if (index > lastIndex) parts.push(line.slice(lastIndex, index));
    const href = match[0].replace(/[).,;:]+$/, "");
    parts.push(
      <a
        key={index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline"
        onClick={(event) => {
          event.preventDefault();
          followMessageLink(href);
        }}
      >
        {href}
      </a>,
    );
    lastIndex = index + href.length;
  }
  if (lastIndex < line.length) parts.push(line.slice(lastIndex));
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

/** Splits plain text at the first quoted block, so what follows can fold away. */
function splitQuoted(text: string): { readonly own: string; readonly quoted: string } {
  const lines = text.split("\n");
  const start = lines.findIndex(
    (line, index) =>
      line.startsWith(">") ||
      (QUOTE_HEADER.test(line.trim()) && (lines[index + 1] ?? "").startsWith(">")),
  );
  if (start <= 0) return { own: text, quoted: "" };
  return { own: lines.slice(0, start).join("\n").trimEnd(), quoted: lines.slice(start).join("\n") };
}

function TextBlocks({ text }: { readonly text: string }) {
  return textBlocks(text).map((block) =>
    block.quoted ? (
      <blockquote key={block.start} className="my-1 border-hairline border-l-2 pl-3 text-muted-foreground">
        {linkify(block.text)}
      </blockquote>
    ) : (
      <span key={block.start}>
        {linkify(block.text)}
        {"\n"}
      </span>
    ),
  );
}

function PlainText({ text }: { readonly text: string }) {
  const { own, quoted } = splitQuoted(text);
  const [shown, setShown] = useState(false);
  return (
    <div
      className="select-text whitespace-pre-wrap break-words text-[14.5px] leading-[1.6]"
      data-body="text"
    >
      <TextBlocks text={own} />
      {quoted === "" ? null : (
        <>
          <QuoteToggle shown={shown} onToggle={() => setShown(!shown)} />
          {shown ? <TextBlocks text={quoted} /> : null}
        </>
      )}
    </div>
  );
}

export function MessageBody({ body }: { readonly body: MessageBodyContent }) {
  if (!body.isDownloaded) {
    return (
      <p
        className="flex items-center gap-2 text-[14px] text-muted-foreground"
        data-body="not-downloaded"
      >
        <CloudDownloadIcon className="size-4 shrink-0" />
        Apple Mail hasn't downloaded this message yet. It appears here as soon as Mail has it.
      </p>
    );
  }
  if (body.html !== null && body.html.trim() !== "") {
    return <HtmlFrame html={body.html} />;
  }
  if (body.text !== null && body.text.trim() !== "") return <PlainText text={body.text} />;
  return <p className="text-[13px] text-muted-foreground italic">This message has no text.</p>;
}
