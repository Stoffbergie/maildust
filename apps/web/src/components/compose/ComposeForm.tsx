import { useAtomValue } from "@effect/atom-react";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, type Editor, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  BoldIcon,
  CircleAlertIcon,
  ItalicIcon,
  ListIcon,
  ListOrderedIcon,
  PaperclipIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";

import { MOD } from "~/commands";
import { displayName } from "~/lib/addresses";
import { formatFileSize, isMac } from "~/lib/utils";
import {
  type ComposeDraft,
  addFilesToDraft,
  closeCompose,
  discardDraft,
  draftProblem,
  editAsNewDraft,
  removeAttachment,
  replyFocusAtom,
  sendDraft,
  updateDraft,
} from "~/state/compose";
import { takeTypeAhead } from "~/state/typeAhead";
import { fromPickerAtom, setFromPicker } from "~/state/ui";

import { HtmlFrame } from "../reader/MessageBody";
import { Button } from "../ui/button";
import { Keys } from "../ui/kbd";
import { Tooltip } from "../ui/tooltip";
import { AddressField } from "./AddressField";
import { FromPicker } from "./FromPicker";

export type ComposeVariant = "page" | "inline";

const KIND_LEAD: Record<ComposeDraft["kind"], string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

function isSendShortcut(event: KeyboardEvent | React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.key === "Enter";
}

function isSenderShortcut(event: React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.shiftKey && event.key.toLowerCase() === "f";
}

function FormatButton({
  label,
  active,
  onClick,
  children,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip label={label} side="top">
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-pressed={active}
        data-pressed={active ? "" : undefined}
        onPointerDown={(event) => event.preventDefault()}
        onClick={onClick}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

function FormatBar({ editor }: { readonly editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      bullet: current.isActive("bulletList"),
      ordered: current.isActive("orderedList"),
    }),
  });
  return (
    <div className="flex items-center">
      <FormatButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
        <BoldIcon />
      </FormatButton>
      <FormatButton
        label="Italic"
        active={state.italic}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <ItalicIcon />
      </FormatButton>
      <FormatButton
        label="Bulleted list"
        active={state.bullet}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <ListIcon />
      </FormatButton>
      <FormatButton
        label="Numbered list"
        active={state.ordered}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrderedIcon />
      </FormatButton>
    </div>
  );
}

function QuotedOriginal({ draft }: { readonly draft: ComposeDraft }) {
  const [open, setOpen] = useState(false);
  if (draft.quoted === null) return null;
  if (open) {
    return (
      <div className="mt-4 opacity-90" data-quoted="">
        <HtmlFrame html={draft.quoted.html} foldQuotes={false} />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      title={draft.quoted.header}
      className="mt-4 max-w-full truncate text-left text-[13px] text-muted-foreground hover:text-foreground"
      data-quoted=""
    >
      {draft.kind === "forward" ? "Forwarded message below" : draft.quoted.header}
    </button>
  );
}

function AttachmentList({ draft }: { readonly draft: ComposeDraft }) {
  if (draft.attachments.length === 0 && draft.pendingAttachments === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-1.5" data-compose-attachments="">
      {draft.attachments.map((attachment) => (
        <span
          key={attachment.id}
          className="flex h-8 max-w-64 items-center gap-2 rounded-lg border border-hairline pr-1 pl-2.5 text-[13px]"
        >
          <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{attachment.fileName}</span>
          <span className="shrink-0 text-muted-foreground">{formatFileSize(attachment.size)}</span>
          <button
            type="button"
            aria-label={`Remove ${attachment.fileName}`}
            onClick={() => removeAttachment(draft.id, attachment.id)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        </span>
      ))}
      {draft.pendingAttachments > 0 ? (
        <span className="flex h-8 items-center px-2 text-[13px] text-muted-foreground">
          Adding {draft.pendingAttachments === 1 ? "a file" : `${draft.pendingAttachments} files`}…
        </span>
      ) : null}
    </div>
  );
}

function isUntouchedReply(draft: ComposeDraft): boolean {
  return draft.text.trim() === "" && draft.attachments.length === 0 && draft.kind !== "forward";
}

/**
 * Writing a message, as a sentence: who it is from, who it is to, what it says. The page variant
 * fills the main column; the inline variant sits at the bottom of the conversation it answers.
 * Command-Enter sends, Escape leaves and keeps the draft.
 */
export function ComposeForm({
  draft,
  variant,
}: {
  readonly draft: ComposeDraft;
  readonly variant: ComposeVariant;
}) {
  const [attempted, setAttempted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showCcBcc, setShowCcBcc] = useState(draft.showCcBcc);
  const [editingRecipients, setEditingRecipients] = useState(
    variant === "page" || draft.kind === "forward" || draft.to.length === 0,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const handledFocus = useRef(0);
  const replyFocus = useAtomValue(replyFocusAtom);
  const pickerOpen = useAtomValue(fromPickerAtom) === draft.id;
  const problem = draftProblem(draft);
  const mayHaveSent = draft.status._tag === "uncertain";
  let failure: string | null = null;
  if (draft.status._tag === "failed" || draft.status._tag === "uncertain") {
    failure = draft.status.message;
  }
  const shownProblem = failure ?? (attempted ? problem : null);

  function send() {
    setAttempted(true);
    void sendDraft(draft.id);
  }

  function leave() {
    if (variant === "page") {
      closeCompose();
      return;
    }
    if (isUntouchedReply(draft)) discardDraft(draft.id);
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: false,
          codeBlock: false,
          horizontalRule: false,
          link: { openOnClick: false, autolink: true },
        }),
        Placeholder.configure({
          placeholder: draft.kind === "forward" ? "Add a note" : "Write",
        }),
      ],
      content: draft.html === "" ? draft.initialHtml : draft.html,
      editorProps: {
        attributes: {
          class: "tiptap text-[15px] leading-[1.6]",
          "aria-label": "Message body",
          "data-compose-editor": "",
        },
        handleKeyDown: (_view, event) => {
          if (!isSendShortcut(event)) return false;
          event.preventDefault();
          send();
          return true;
        },
      },
      onUpdate: ({ editor: current }) => {
        updateDraft(draft.id, {
          html: current.isEmpty ? "" : current.getHTML(),
          text: current.getText({ blockSeparator: "\n\n" }),
        });
      },
    },
    [draft.id],
  );

  useEffect(() => {
    if (editor === null) return;
    if (replyFocus.draftId !== draft.id || replyFocus.serial === handledFocus.current) return;
    handledFocus.current = replyFocus.serial;
    editor.commands.focus("end");
    const typed = takeTypeAhead();
    if (typed !== "") editor.commands.insertContent(typed);
  }, [editor, replyFocus, draft.id]);

  const wasPickerOpen = useRef(pickerOpen);
  useEffect(() => {
    if (wasPickerOpen.current && !pickerOpen) editor?.commands.focus();
    wasPickerOpen.current = pickerOpen;
  }, [pickerOpen, editor]);

  const recipientsSummary = [...draft.to, ...draft.cc].map(displayName).join(", ");

  return (
    <div
      className="relative flex flex-col"
      data-compose={variant}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (isSendShortcut(event)) {
          event.preventDefault();
          send();
          return;
        }
        if (isSenderShortcut(event)) {
          event.preventDefault();
          setFromPicker(draft.id);
          return;
        }
        if (event.key === "Escape" && !pickerOpen) {
          event.preventDefault();
          event.stopPropagation();
          leave();
        }
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        setDragging(false);
        void addFilesToDraft(draft.id, [...event.dataTransfer.files]);
      }}
    >
      <div className="flex min-h-9 items-center gap-3">
        <span className="w-14 shrink-0 text-[14px] text-muted-foreground">
          {variant === "inline" ? KIND_LEAD[draft.kind] : "From"}
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {variant === "inline" ? <span className="text-[14px] text-muted-foreground">from</span> : null}
          <FromPicker draft={draft} />
        </div>
      </div>
      {editingRecipients ? (
        <>
          <AddressField
            label="To"
            addresses={draft.to}
            onChange={(to) => updateDraft(draft.id, { to })}
            autoFocus={variant === "page" ? draft.to.length === 0 : draft.kind === "forward"}
            trailing={
              showCcBcc ? null : (
                <button
                  type="button"
                  onClick={() => {
                    setShowCcBcc(true);
                    updateDraft(draft.id, { showCcBcc: true });
                  }}
                  className="mt-[3px] shrink-0 text-[13.5px] text-muted-foreground hover:text-foreground"
                >
                  Cc Bcc
                </button>
              )
            }
          />
          {showCcBcc ? (
            <>
              <AddressField label="Cc" addresses={draft.cc} onChange={(cc) => updateDraft(draft.id, { cc })} />
              <AddressField
                label="Bcc"
                addresses={draft.bcc}
                onChange={(bcc) => updateDraft(draft.id, { bcc })}
              />
            </>
          ) : null}
        </>
      ) : (
        <div className="flex min-h-9 items-center gap-3">
          <span className="w-14 shrink-0 text-[14px] text-muted-foreground">To</span>
          <button
            type="button"
            onClick={() => setEditingRecipients(true)}
            className="min-w-0 truncate rounded-md px-1.5 py-1 text-left text-[14px] hover:bg-hover"
            data-recipients-summary=""
          >
            {recipientsSummary}
          </button>
        </div>
      )}
      {variant === "page" ? (
        <input
          value={draft.subject}
          aria-label="Subject"
          placeholder="Subject"
          onChange={(event) => updateDraft(draft.id, { subject: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              editor?.commands.focus("start");
            }
          }}
          className="mt-4 h-10 select-text bg-transparent font-semibold text-[22px] tracking-[-0.01em] outline-none placeholder:font-normal placeholder:text-muted-foreground"
        />
      ) : null}
      <div
        className={variant === "page" ? "mt-3 min-h-48 cursor-text" : "mt-3 min-h-24 cursor-text"}
        onClick={() => editor?.commands.focus()}
      >
        <EditorContent editor={editor} />
      </div>
      <QuotedOriginal draft={draft} />
      <AttachmentList draft={draft} />
      {shownProblem === null ? null : (
        <p role="alert" className="mt-4 flex items-start gap-2 text-[14px] text-destructive" data-compose-problem="">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>{shownProblem}</span>
        </p>
      )}
      <footer className="mt-5 flex items-center gap-1">
        {mayHaveSent ? (
          <Button variant="default" size="lg" onClick={() => editAsNewDraft(draft.id)} data-edit-as-new="">
            Edit as new message
          </Button>
        ) : (
          <Button
            variant="default"
            size="lg"
            onClick={send}
            disabled={draft.status._tag === "submitting" || draft.status._tag === "scheduled"}
            data-send-button=""
          >
            {failure === null ? "Send" : "Try again"}
            <Keys
              keys={[MOD, "↩"]}
              className="[&_kbd]:border-transparent [&_kbd]:bg-accent-foreground/15 [&_kbd]:text-accent-foreground"
            />
          </Button>
        )}
        <span className="mx-2 h-5 w-px bg-hairline" />
        {editor === null ? null : <FormatBar editor={editor} />}
        <Tooltip label="Attach files" side="top">
          <Button variant="ghost" size="icon" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
            <PaperclipIcon />
          </Button>
        </Tooltip>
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
        <span className="flex-1" />
        <Tooltip label="Discard draft" side="top">
          <Button variant="ghost" size="icon" aria-label="Discard draft" onClick={() => discardDraft(draft.id)}>
            <Trash2Icon />
          </Button>
        </Tooltip>
      </footer>
      {dragging ? (
        <div className="pointer-events-none absolute -inset-3 flex items-center justify-center rounded-xl border-2 border-accent/60 border-dashed bg-accent-tint font-medium text-[14px] text-accent">
          Drop files to attach
        </div>
      ) : null}
    </div>
  );
}
