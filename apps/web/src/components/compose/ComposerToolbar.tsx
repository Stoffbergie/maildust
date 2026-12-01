import { Popover } from "@base-ui/react/popover";
import { type Editor, useEditorState } from "@tiptap/react";
import {
  BoldIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  PaperclipIcon,
  SendIcon,
  TextQuoteIcon,
  Trash2Icon,
  UnderlineIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import {
  type ComposeDraft,
  addFilesToDraft,
  discardDraft,
  draftProblem,
  editAsNewDraft,
} from "~/state/compose";
import { attachLatest, canAttachLatest } from "~/state/latestFiles";

import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";

function LinkPopover({
  editor,
  open,
  onOpenChange,
  active,
}: {
  readonly editor: Editor;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly active: boolean;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [href, setHref] = useState("");

  function apply() {
    const trimmed = href.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (trimmed === "") {
      chain.unsetLink().run();
    } else if (editor.state.selection.empty && !editor.isActive("link")) {
      chain
        .insertContent({
          type: "text",
          text: trimmed,
          marks: [{ type: "link", attrs: { href: trimmed } }],
        })
        .run();
    } else {
      chain.setLink({ href: trimmed }).run();
    }
    onOpenChange(false);
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setHref((editor.getAttributes("link").href as string | undefined) ?? "");
        onOpenChange(next);
        if (!next) editor.commands.focus();
      }}
    >
      <span ref={anchor} className="flex">
        <IconButton
          label="Link"
          tooltipSide="top"
          active={active}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            setHref((editor.getAttributes("link").href as string | undefined) ?? "");
            onOpenChange(!open);
          }}
        >
          <LinkIcon {...ICON} />
        </IconButton>
      </span>
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side="top"
          align="start"
          sideOffset={8}
          className="z-[130]"
        >
          <Popover.Popup
            className="app-no-drag w-80 rounded-popover border border-popover-border bg-popover p-1 shadow-popover outline-none transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0"
            finalFocus={false}
          >
            <input
              autoFocus
              value={href}
              aria-label="Link address"
              placeholder="Paste or type a link"
              onChange={(event) => setHref(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  apply();
                }
              }}
              className="h-option w-full select-text rounded-button bg-transparent px-3 text-fg outline-none"
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Attaching: files from the Mac, and on the desktop the newest screenshot or download in one step.
 */
function AttachControl({
  draftId,
  onChooseFiles,
}: {
  readonly draftId: string;
  readonly onChooseFiles: () => void;
}) {
  if (!canAttachLatest()) {
    return (
      <IconButton label="Attach files" tooltipSide="top" onClick={onChooseFiles}>
        <PaperclipIcon {...ICON} />
      </IconButton>
    );
  }
  return (
    <Menu>
      <Tooltip label="Attach" side="top">
        <MenuTrigger
          aria-label="Attach"
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none hover:bg-soft focus-visible:bg-soft data-popup-open:bg-soft"
          data-attach-menu=""
        >
          <PaperclipIcon {...ICON} />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup side="top">
        <MenuItem onClick={onChooseFiles}>Choose files…</MenuItem>
        <MenuItem onClick={() => void attachLatest(draftId, "screenshot")}>
          Latest screenshot
        </MenuItem>
        <MenuItem onClick={() => void attachLatest(draftId, "download")}>Latest download</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/**
 * The bar under the editor: formats, attach, then discard and Send. What stops the message from
 * going sits just before discard, in words.
 */
export function ComposerToolbar({
  draft,
  editor,
  attempted,
  linkOpen,
  onLinkOpenChange,
  onSend,
  sendLabel,
}: {
  readonly draft: ComposeDraft;
  readonly editor: Editor;
  readonly attempted: boolean;
  readonly linkOpen: boolean;
  readonly onLinkOpenChange: (open: boolean) => void;
  readonly onSend: (options: { readonly keepInInbox: boolean }) => void;
  readonly sendLabel: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const formats = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      link: current.isActive("link"),
      bullet: current.isActive("bulletList"),
      quote: current.isActive("blockquote"),
    }),
  });
  const problem = draftProblem(draft);
  const mayHaveSent = draft.status._tag === "uncertain";
  let failure: string | null = null;
  if (draft.status._tag === "failed" || draft.status._tag === "uncertain") {
    failure = draft.status.message;
  }
  const shownProblem = failure ?? (attempted ? problem : null);
  const keepFocus = (event: React.PointerEvent) => event.preventDefault();
  return (
    <div
      className="flex h-toolbar shrink-0 items-center gap-0.5 border-t border-composer-divider pr-3 pl-3.5"
      data-compose-toolbar=""
    >
      <IconButton
        label="Bold"
        tooltipSide="top"
        active={formats.bold}
        onPointerDown={keepFocus}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <BoldIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Italic"
        tooltipSide="top"
        active={formats.italic}
        onPointerDown={keepFocus}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <ItalicIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Underline"
        tooltipSide="top"
        active={formats.underline}
        onPointerDown={keepFocus}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <UnderlineIcon {...ICON} />
      </IconButton>
      <LinkPopover
        editor={editor}
        open={linkOpen}
        onOpenChange={onLinkOpenChange}
        active={formats.link}
      />
      <IconButton
        label="Bulleted list"
        tooltipSide="top"
        active={formats.bullet}
        onPointerDown={keepFocus}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <ListIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Quote"
        tooltipSide="top"
        active={formats.quote}
        onPointerDown={keepFocus}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <TextQuoteIcon {...ICON} />
      </IconButton>
      <span className="flex h-4 w-[17px] shrink-0 justify-center" aria-hidden="true">
        <span className="h-4 w-px bg-composer-border" />
      </span>
      <AttachControl draftId={draft.id} onChooseFiles={() => fileInput.current?.click()} />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void addFilesToDraft(draft.id, [...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <span className="flex min-w-0 flex-1 justify-end px-3">
        {shownProblem === null ? null : (
          <span
            role="alert"
            className="truncate text-label text-danger"
            title={shownProblem}
            data-compose-problem=""
          >
            {shownProblem}
          </span>
        )}
      </span>
      <IconButton label="Discard draft" tooltipSide="top" onClick={() => discardDraft(draft.id)}>
        <Trash2Icon {...ICON} />
      </IconButton>
      <span className="w-2 shrink-0" />
      {mayHaveSent ? (
        <Button onClick={() => editAsNewDraft(draft.id)} data-edit-as-new="">
          Edit as new message
        </Button>
      ) : (
        <Button
          onClick={(event) => onSend({ keepInInbox: event.altKey })}
          disabled={draft.status._tag === "submitting" || draft.status._tag === "scheduled"}
          className="pr-3.5 pl-3"
          data-send-button=""
        >
          <SendIcon size={14} strokeWidth={2.2} aria-hidden="true" />
          {failure === null ? sendLabel : "Try again"}
        </Button>
      )}
    </div>
  );
}
