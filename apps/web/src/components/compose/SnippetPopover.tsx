import { useAtomValue } from "@effect/atom-react";
import { Popover } from "@base-ui/react/popover";
import type { Editor } from "@tiptap/react";
import { FileTextIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { textToHtml } from "~/lib/html";
import { cn } from "~/lib/utils";
import {
  type ReplySnippet,
  openSnippetDialog,
  snippetPreview,
  snippetsAtom,
} from "~/state/snippets";

import { ICON } from "../ui/icons";
import { Tooltip } from "../ui/tooltip";
import { claimComposerEscape } from "./composerEscape";

interface SnippetOption {
  readonly id: string;
  readonly label: string;
  readonly preview: string | null;
  readonly choose: () => void;
}

function matchesQuery(snippet: ReplySnippet, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystack = `${snippet.title} ${snippet.body}`.toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Quiet popover in the composer toolbar for inserting reusable reply snippets (⌘;) or saving
 * the current draft text as a snippet.
 */
export function SnippetPopover({
  open,
  onOpenChange,
  editor,
  draftText,
  disabled,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editor: Editor;
  readonly draftText: string;
  readonly disabled: boolean;
}) {
  const snippets = useAtomValue(snippetsAtom);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const [mounted, setMounted] = useState(open);
  const listboxRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMounted(true);
      setQuery("");
      setHighlight(0);
    }
  }

  const options: Array<SnippetOption> = [];
  if (open || mounted) {
    for (const snippet of snippets) {
      if (!matchesQuery(snippet, query)) continue;
      options.push({
        id: `snippet:${snippet.id}`,
        label: snippet.title,
        preview: snippetPreview(snippet.body),
        choose: () => {
          editor.chain().focus().insertContent(textToHtml(snippet.body)).run();
        },
      });
    }
    const trimmedDraft = draftText.trim();
    if (trimmedDraft !== "") {
      options.push({
        id: "save-draft",
        label: "Save draft as snippet…",
        preview: null,
        choose: () => openSnippetDialog({ initialBody: trimmedDraft }),
      });
    }
    options.push({
      id: "new-snippet",
      label: "New snippet…",
      preview: null,
      choose: () => openSnippetDialog(),
    });
  }

  const active = Math.min(highlight, Math.max(0, options.length - 1));
  const activeId = options[active]?.id ?? null;

  useEffect(() => {
    if (!open || activeId === null || !keyboardNav.current) return;
    keyboardNav.current = false;
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-snippet-option="${CSS.escape(activeId)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  function select(option: SnippetOption | undefined) {
    if (option === undefined) return;
    onOpenChange(false);
    option.choose();
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key") claimComposerEscape(details.event);
        onOpenChange(next);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) setMounted(false);
      }}
    >
      <Tooltip label="Snippets" side="top">
        <Popover.Trigger
          disabled={disabled}
          aria-label="Snippets"
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft"
          data-snippet-trigger=""
        >
          <FileTextIcon {...ICON} />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-[130]"
        >
          <Popover.Popup
            className="app-no-drag w-[min(320px,calc(100vw-24px))] origin-(--transform-origin) rounded-popover border border-popover-border bg-popover p-1 text-fg shadow-popover outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:duration-100 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none"
            finalFocus={false}
            data-snippet-menu=""
          >
            <input
              autoFocus
              value={query}
              spellCheck={false}
              autoComplete="off"
              placeholder="Find a snippet…"
              aria-label="Find a snippet"
              className="h-option w-full select-text border-b border-hairline-strong bg-transparent px-3 text-ui text-fg outline-none placeholder:text-secondary"
              onChange={(event) => {
                keyboardNav.current = true;
                setQuery(event.target.value);
                setHighlight(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  keyboardNav.current = true;
                  setHighlight(Math.min(options.length - 1, active + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  keyboardNav.current = true;
                  setHighlight(Math.max(0, active - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  select(options[active]);
                }
              }}
              data-snippet-field=""
            />
            <div
              ref={listboxRef}
              role="listbox"
              aria-label="Snippets"
              className="flex max-h-[min(20rem,calc(var(--available-height,320px)-48px))] flex-col gap-0.5 overflow-y-auto overscroll-contain pt-1"
            >
              {options.map((option, index) => (
                <div
                  key={option.id}
                  role="option"
                  aria-selected={index === active}
                  onPointerMove={() => {
                    keyboardNav.current = false;
                    if (index !== active) setHighlight(index);
                  }}
                  onClick={() => select(option)}
                  className={cn(
                    "flex h-option shrink-0 cursor-default items-center gap-3 rounded-clip px-3",
                    index === active && "bg-popover-chosen",
                  )}
                  data-snippet-option={option.id}
                >
                  <span className="min-w-0 shrink-0 truncate font-medium text-fg">
                    {option.label}
                  </span>
                  {option.preview === null ? null : (
                    <span className="min-w-0 flex-1 truncate text-right text-label text-secondary">
                      {option.preview}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
