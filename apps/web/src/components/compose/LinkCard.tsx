import { Popover } from "@base-ui/react/popover";
import { type Editor, getMarkRange, posToDOMRect } from "@tiptap/react";
import { UnlinkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { claimComposerEscape } from "./composerEscape";
import { linkAddressFrom } from "./linkAddress";

interface Range {
  readonly from: number;
  readonly to: number;
}

/** What the card works on: the whole link under the caret, or else the selected text. */
interface LinkTarget {
  readonly range: Range;
  readonly selection: Range;
  readonly href: string | null;
}

function linkTargetOf(editor: Editor): LinkTarget {
  const { state } = editor;
  const selection = { from: state.selection.from, to: state.selection.to };
  const linkType = state.schema.marks.link;
  const href = editor.getAttributes("link").href as string | undefined;
  if (linkType === undefined || href === undefined || !editor.isActive("link")) {
    return { range: selection, selection, href: null };
  }
  const link = getMarkRange(state.selection.$from, linkType, { href }) ?? selection;
  return { range: { from: link.from, to: link.to }, selection, href };
}

function returnToText(editor: Editor, target: LinkTarget, onClose: () => void) {
  editor.view.focus();
  onClose();
  editor.commands.setTextSelection(target.selection);
}

function isInside(range: Range, editor: Editor): boolean {
  const { from, to } = editor.state.selection;
  return from >= range.from && to <= range.to;
}

/**
 * The link under the caret or for the selected text, in a small card beside that text: its
 * address to type or change, and Remove link when there is one. Enter applies, an empty address
 * removes the link, and Escape returns to the text as it was.
 */
export function LinkCard({
  editor,
  focusAddress,
  onClose,
}: {
  readonly editor: Editor;
  /** Whether the card opens ready to type, rather than showing the link under a click. */
  readonly focusAddress: boolean;
  readonly onClose: () => void;
}) {
  const [target] = useState(() => linkTargetOf(editor));
  const [address, setAddress] = useState(target.href ?? "");
  const [refused, setRefused] = useState(false);
  const anchor = {
    getBoundingClientRect: () => posToDOMRect(editor.view, target.range.from, target.range.to),
  };

  useEffect(() => {
    function closeWhenCaretLeaves() {
      if (!isInside(target.range, editor)) onClose();
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      returnToText(editor, target, onClose);
    }
    const editorElement = editor.view.dom;
    editor.on("selectionUpdate", closeWhenCaretLeaves);
    editor.on("update", onClose);
    editorElement.addEventListener("keydown", closeOnEscape);
    return () => {
      editor.off("selectionUpdate", closeWhenCaretLeaves);
      editor.off("update", onClose);
      editorElement.removeEventListener("keydown", closeOnEscape);
    };
  }, [editor, target, onClose]);

  function removeLink() {
    editor.view.focus();
    onClose();
    editor
      .chain()
      .setTextSelection(target.range)
      .unsetLink()
      .setTextSelection(target.selection)
      .run();
  }

  function apply() {
    const result = linkAddressFrom(address);
    if (result._tag === "refused") {
      setRefused(true);
      return;
    }
    if (result._tag === "empty") {
      if (target.href === null) returnToText(editor, target, onClose);
      else removeLink();
      return;
    }
    editor.view.focus();
    onClose();
    const isCaretOnly = target.range.from === target.range.to;
    if (isCaretOnly) {
      editor
        .chain()
        .insertContentAt(target.range.from, {
          type: "text",
          text: address.trim(),
          marks: [{ type: "link", attrs: { href: result.href } }],
        })
        .run();
      return;
    }
    editor
      .chain()
      .setTextSelection(target.range)
      .setLink({ href: result.href })
      .setTextSelection(target.selection)
      .run();
  }

  return (
    <Popover.Root
      open
      modal={false}
      onOpenChange={(open, details) => {
        if (open) return;
        if (details.reason === "escape-key") {
          claimComposerEscape(details.event);
          returnToText(editor, target, onClose);
        } else {
          onClose();
        }
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-[130]"
        >
          <Popover.Popup
            initialFocus={false}
            finalFocus={false}
            className="app-no-drag flex w-[min(22.5rem,calc(100vw-24px))] origin-(--transform-origin) flex-col rounded-popover border border-popover-border bg-popover p-1 shadow-popover outline-none transition-[opacity,scale] duration-120 ease-(--ease-out-quick) starting:[scale:var(--motion-popover-scale)] starting:opacity-0"
            data-link-card=""
          >
            <div className="flex items-center gap-1">
              <input
                autoFocus={focusAddress}
                value={address}
                aria-label="Link address"
                aria-invalid={refused || undefined}
                placeholder="Paste or type a link"
                spellCheck={false}
                autoComplete="off"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => {
                  setAddress(event.target.value);
                  setRefused(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  apply();
                }}
                className="h-option min-w-0 flex-1 select-text truncate rounded-clip bg-transparent px-3 text-fg outline-none"
              />
              {target.href === null ? null : (
                <IconButton label="Remove link" tooltipSide="top" onClick={removeLink}>
                  <UnlinkIcon {...ICON} />
                </IconButton>
              )}
            </div>
            {refused ? (
              <p role="alert" className="px-3 pb-2 text-label text-danger">
                Use a web or email address
              </p>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
