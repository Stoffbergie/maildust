import { useAtomValue } from "@effect/atom-react";
import type { MessageBody as MessageBodyContent } from "@mailbridge/contracts";
import { useRef, useState } from "react";
import type * as React from "react";

import { cn } from "~/lib/utils";
import { type ColorScheme, colorSchemeAtom } from "~/state/ui";

const FRAME_POLICY =
  "default-src 'none'; img-src data: cid:; media-src data:; font-src data:; style-src 'unsafe-inline'";
const DESIGNED_MARKERS = /bgcolor\s*=|background(-color)?\s*:|[^-]color\s*:/i;
const MIN_FRAME_HEIGHT = 24;

function frameDocument(html: string, scheme: ColorScheme, designed: boolean): string {
  const themed = scheme === "dark" && !designed;
  const text = themed ? "#e6e6e9" : "#1d1d1f";
  const link = themed ? "#6cb2ff" : "#0a66d6";
  const quote = themed ? "#a1a1aa" : "#6e6e73";
  const rule = themed ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.14)";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><base target="_blank"><style>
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
 * grown to its content so the reader scrolls as one page.
 */
export function HtmlFrame({ html }: { readonly html: string }) {
  const scheme = useAtomValue(colorSchemeAtom);
  const designed = DESIGNED_MARKERS.test(html);
  const [height, setHeight] = useState(MIN_FRAME_HEIGHT);
  const cleanup = useRef<(() => void) | null>(null);

  function attach(frame: HTMLIFrameElement) {
    cleanup.current?.();
    const document = frame.contentDocument;
    if (document === null) return;
    const measure = () => {
      const next = Math.max(MIN_FRAME_HEIGHT, Math.ceil(document.documentElement.scrollHeight));
      setHeight((current) => (current === next ? current : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    if (document.body !== null) observer.observe(document.body);
    const openLink = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (target === null) return;
      event.preventDefault();
      const href = target.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) window.open(href, "_blank", "noopener,noreferrer");
    };
    document.addEventListener("click", openLink);
    measure();
    cleanup.current = () => {
      observer.disconnect();
      document.removeEventListener("click", openLink);
    };
  }

  return (
    <div
      className={cn(designed && scheme === "dark" && "rounded-lg bg-paper p-4")}
      data-body="html"
      data-designed={designed || undefined}
    >
      <iframe
        title="Message"
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={frameDocument(html, scheme, designed)}
        onLoad={(event) => attach(event.currentTarget)}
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

export function MessageBody({ body }: { readonly body: MessageBodyContent }) {
  if (body.html !== null && body.html.trim() !== "") return <HtmlFrame html={body.html} />;
  if (body.text !== null && body.text.trim() !== "") return <PlainText text={body.text} />;
  return <p className="text-[13px] text-muted-foreground italic">This message has no text.</p>;
}
