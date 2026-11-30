import { useAtomValue } from "@effect/atom-react";
import type { MessageBody as MessageBodyContent } from "@mailbridge/contracts";
import { CloudDownloadIcon, ImageOffIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { isWebLink, openWebLink } from "~/lib/links";
import { cn } from "~/lib/utils";
import { startMessageFromLink } from "~/state/compose";
import { type ColorScheme, colorSchemeAtom } from "~/state/ui";

import { Button } from "../ui/button";

/** Nothing runs and nothing loads from the network. */
const FRAME_POLICY =
  "default-src 'none'; img-src data: cid:; media-src data:; font-src data:; style-src 'unsafe-inline'";
/** The same, except images, and only images, may load from the web: for one message, on request. */
const FRAME_POLICY_WITH_REMOTE_IMAGES =
  "default-src 'none'; img-src data: cid: https: http:; media-src data:; font-src data:; style-src 'unsafe-inline'";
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

function frameDocument(
  html: string,
  scheme: ColorScheme,
  designed: boolean,
  remoteImages: boolean,
): string {
  const themed = scheme === "dark" && !designed;
  const text = themed ? "#e6e6e9" : "#1d1d1f";
  const link = themed ? "#6cb2ff" : "#0a66d6";
  const quote = themed ? "#a1a1aa" : "#6e6e73";
  const rule = themed ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.14)";
  const policy = remoteImages ? FRAME_POLICY_WITH_REMOTE_IMAGES : FRAME_POLICY;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>
:root{color-scheme:${themed ? "dark" : "light"}}
html,body{margin:0;padding:0;background:transparent}
body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;color:${text};overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
a{color:${link}}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:.6em 0 .6em .2em;padding-left:.9em;border-left:2px solid ${rule};color:${quote}}
p:first-child{margin-top:0}
</style></head><body>${html}</body></html>`;
}

/**
 * Renders a message's HTML in a frame that cannot run scripts or load anything from the network,
 * except images when `remoteImages` is set, grown to its content so the reader scrolls as one
 * page. Links never navigate the frame or the app.
 *
 * The document is written into the frame and measured before the browser paints, so the message
 * appears at its full size in one frame. A frame loaded from `srcdoc` would paint empty first.
 * A document's policy can only be tightened, never loosened, so allowing remote images replaces
 * the frame with a new one.
 */
export function HtmlFrame({
  html,
  remoteImages = false,
}: {
  readonly html: string;
  readonly remoteImages?: boolean;
}) {
  const scheme = useAtomValue(colorSchemeAtom);
  const designed = DESIGNED_MARKERS.test(html);
  const [height, setHeight] = useState(MIN_FRAME_HEIGHT);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const content = frameDocument(html, scheme, designed, remoteImages);

  useLayoutEffect(() => {
    const frameDocumentNode = frameRef.current?.contentDocument;
    if (frameDocumentNode === null || frameDocumentNode === undefined) return;
    frameDocumentNode.open();
    frameDocumentNode.write(content);
    frameDocumentNode.close();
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
  }, [content, frameRef]);

  return (
    <div
      className={cn(designed && scheme === "dark" && "rounded-lg bg-paper p-4")}
      data-body="html"
      data-designed={designed || undefined}
    >
      <iframe
        key={remoteImages ? "remote-images-allowed" : "remote-images-blocked"}
        ref={frameRef}
        title="Message"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        className="block w-full border-0"
        style={{ height }}
      />
    </div>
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

function PlainText({ text }: { readonly text: string }) {
  return (
    <div
      className="select-text whitespace-pre-wrap break-words text-[14px] leading-[1.55]"
      data-body="text"
    >
      {textBlocks(text).map((block) =>
        block.quoted ? (
          <blockquote
            key={block.start}
            className="my-1 border-border border-l-2 pl-3 text-muted-foreground"
          >
            {linkify(block.text)}
          </blockquote>
        ) : (
          <span key={block.start}>
            {linkify(block.text)}
            {"\n"}
          </span>
        ),
      )}
    </div>
  );
}

function RemoteImagesBar({ onLoad }: { readonly onLoad: () => void }) {
  return (
    <div
      className="mb-3 flex items-center gap-2.5 rounded-lg border border-border bg-muted/60 py-1.5 pr-1.5 pl-3 text-xs text-muted-foreground"
      data-remote-images="blocked"
    >
      <ImageOffIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">Remote images are hidden to protect your privacy.</span>
      <Button size="sm" variant="ghost" onClick={onLoad} data-load-remote-images="">
        Load images
      </Button>
    </div>
  );
}

export function MessageBody({
  body,
  onLoadRemoteImages,
}: {
  readonly body: MessageBodyContent;
  readonly onLoadRemoteImages: () => void;
}) {
  if (!body.isDownloaded) {
    return (
      <p
        className="flex items-center gap-2 text-[13px] text-muted-foreground"
        data-body="not-downloaded"
      >
        <CloudDownloadIcon className="size-4 shrink-0" />
        Apple Mail hasn't downloaded this message yet. It appears here as soon as Mail has it.
      </p>
    );
  }
  if (body.html !== null && body.html.trim() !== "") {
    return (
      <>
        {body.remoteImages === "blocked" ? <RemoteImagesBar onLoad={onLoadRemoteImages} /> : null}
        <HtmlFrame html={body.html} remoteImages={body.remoteImages === "allowed"} />
      </>
    );
  }
  if (body.text !== null && body.text.trim() !== "") return <PlainText text={body.text} />;
  return <p className="text-[13px] text-muted-foreground italic">This message has no text.</p>;
}
