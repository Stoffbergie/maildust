import { useAtomValue } from "@effect/atom-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { Account } from "@mailbridge/contracts";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, type Editor, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  BoldIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  EllipsisIcon,
  ItalicIcon,
  ListIcon,
  ListOrderedIcon,
  PaperclipIcon,
  SendIcon,
  TextQuoteIcon,
  Trash2Icon,
  UnderlineIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import type * as React from "react";

import { MOD } from "~/commands";
import { formatAddress } from "~/lib/addresses";
import { formatFileSize, isMac } from "~/lib/utils";
import {
  type ComposeDraft,
  addFilesToDraft,
  closeCompose,
  discardDraft,
  draftProblem,
  draftsAtom,
  editAsNewDraft,
  openDraftIdAtom,
  removeAttachment,
  sendDraft,
  updateDraft,
} from "~/state/compose";
import { accounts } from "~/state/mailData";

import { HtmlFrame } from "../reader/MessageBody";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Kbd, KbdGroup } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";
import { AddressField } from "./AddressField";

const TITLES: Record<ComposeDraft["kind"], string> = {
  new: "New Message",
  reply: "Reply",
  replyAll: "Reply All",
  forward: "Forward",
};

function isSendShortcut(event: KeyboardEvent | React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.key === "Enter";
}

function senderLabel(option: { readonly account: Account; readonly address: string }): string {
  const from = formatAddress({ name: option.account.fullName, address: option.address });
  return `${option.account.name} — ${from}`;
}

function FromPicker({ draft }: { readonly draft: ComposeDraft }) {
  const allAccounts = useAtomValue(accounts.atom).value ?? [];
  const options = allAccounts.flatMap((account: Account) =>
    account.addresses.map((address) => ({ account, address })),
  );
  const current = options.find(
    (option) => option.account.id === draft.accountId && option.address === draft.fromAddress,
  );
  return (
    <div className="flex h-9 items-center gap-2 border-border border-b px-4">
      <span className="w-12 shrink-0 text-[13px] text-muted-foreground">From</span>
      <Menu>
        <MenuTrigger
          className="flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-[13px] outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring/40 data-[popup-open]:bg-foreground/[0.06]"
          data-from-picker=""
        >
          <span className="truncate">
            {current === undefined ? "Choose an account" : senderLabel(current)}
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup>
          {options.map((option) => (
            <MenuItem
              key={`${option.account.id}:${option.address}`}
              onClick={() =>
                updateDraft(draft.id, { accountId: option.account.id, fromAddress: option.address })
              }
            >
              <span className="flex min-w-0 flex-col py-0.5 leading-tight">
                <span className="truncate">{option.account.name}</span>
                <span className="truncate text-2xs opacity-75">
                  {formatAddress({ name: option.account.fullName, address: option.address })}
                </span>
              </span>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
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
      underline: current.isActive("underline"),
      bullet: current.isActive("bulletList"),
      ordered: current.isActive("orderedList"),
      quote: current.isActive("blockquote"),
    }),
  });
  return (
    <div className="flex items-center gap-0.5">
      <FormatButton
        label="Bold"
        active={state.bold}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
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
        label="Underline"
        active={state.underline}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <UnderlineIcon />
      </FormatButton>
      <div className="mx-1 h-4 w-px bg-border" />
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
      <FormatButton
        label="Quote"
        active={state.quote}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <TextQuoteIcon />
      </FormatButton>
    </div>
  );
}

function QuotedOriginal({ draft }: { readonly draft: ComposeDraft }) {
  const [open, setOpen] = useState(false);
  if (draft.quoted === null) return null;
  return (
    <div className="px-5 pb-4" data-quoted="">
      {open ? (
        <div className="opacity-90">
          <HtmlFrame html={draft.quoted.html} />
        </div>
      ) : (
        <Tooltip label={draft.quoted.header} side="top">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Show quoted text"
            className="flex h-4 items-center rounded-sm bg-foreground/[0.07] px-1.5 text-muted-foreground hover:bg-foreground/[0.12]"
          >
            <EllipsisIcon className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

function AttachmentRow({ draft }: { readonly draft: ComposeDraft }) {
  if (draft.attachments.length === 0 && draft.pendingAttachments === 0) return null;
  return (
    <div
      className="flex flex-wrap gap-1.5 border-border border-t px-4 py-2.5"
      data-compose-attachments=""
    >
      {draft.attachments.map((attachment) => (
        <span
          key={attachment.id}
          className="flex h-7 max-w-56 items-center gap-1.5 rounded-md border border-border pr-1 pl-2 text-xs"
        >
          <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{attachment.fileName}</span>
          <span className="shrink-0 text-muted-foreground">{formatFileSize(attachment.size)}</span>
          <button
            type="button"
            aria-label={`Remove ${attachment.fileName}`}
            onClick={() => removeAttachment(draft.id, attachment.id)}
            className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08]"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      {draft.pendingAttachments > 0 ? (
        <span className="flex h-7 items-center px-2 text-muted-foreground text-xs">
          Adding {draft.pendingAttachments === 1 ? "a file" : `${draft.pendingAttachments} files`}…
        </span>
      ) : null}
    </div>
  );
}

function ComposeBody({ draft }: { readonly draft: ComposeDraft }) {
  const [attempted, setAttempted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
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
          placeholder:
            draft.kind === "reply" || draft.kind === "replyAll"
              ? "Write your reply"
              : "Write your message",
        }),
      ],
      content: draft.html === "" ? draft.initialHtml : draft.html,
      autofocus: draft.kind === "new" ? false : "start",
      editorProps: {
        attributes: {
          class: "tiptap text-[14px] leading-[1.55]",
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

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.defaultPrevented || !isSendShortcut(event)) return;
        event.preventDefault();
        send();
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
      <FromPicker draft={draft} />
      <AddressField
        label="To"
        addresses={draft.to}
        onChange={(to) => updateDraft(draft.id, { to })}
        autoFocus={draft.kind === "new" || draft.kind === "forward"}
        trailing={
          draft.showCcBcc ? null : (
            <button
              type="button"
              onClick={() => updateDraft(draft.id, { showCcBcc: true })}
              className="mt-[2px] shrink-0 text-[13px] text-muted-foreground hover:text-foreground"
            >
              Cc Bcc
            </button>
          )
        }
      />
      {draft.showCcBcc ? (
        <>
          <AddressField
            label="Cc"
            addresses={draft.cc}
            onChange={(cc) => updateDraft(draft.id, { cc })}
          />
          <AddressField
            label="Bcc"
            addresses={draft.bcc}
            onChange={(bcc) => updateDraft(draft.id, { bcc })}
          />
        </>
      ) : null}
      <div className="flex h-9 items-center gap-2 border-border border-b px-4">
        <span className="w-12 shrink-0 text-[13px] text-muted-foreground">Subject</span>
        <input
          value={draft.subject}
          aria-label="Subject"
          onChange={(event) => updateDraft(draft.id, { subject: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              editor?.commands.focus("start");
            }
          }}
          className="h-full min-w-0 flex-1 select-text bg-transparent text-[13px] outline-none"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="min-h-40 cursor-text px-5 py-4" onClick={() => editor?.commands.focus()}>
          <EditorContent editor={editor} />
        </div>
        <QuotedOriginal draft={draft} />
      </div>
      <AttachmentRow draft={draft} />
      {shownProblem === null ? null : (
        <div
          role="alert"
          className="flex items-start gap-2 border-destructive/25 border-t bg-destructive/8 px-4 py-2 text-[13px] text-destructive-foreground"
          data-compose-problem=""
        >
          <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{shownProblem}</span>
        </div>
      )}
      <footer className="flex h-12 shrink-0 items-center gap-1 border-border border-t px-3">
        {editor === null ? null : <FormatBar editor={editor} />}
        <div className="mx-1 h-4 w-px bg-border" />
        <Tooltip label="Attach files" side="top">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Attach files"
            onClick={() => fileInput.current?.click()}
          >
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
        <div className="flex-1" />
        <Tooltip label="Discard draft" side="top">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Discard draft"
            onClick={() => discardDraft(draft.id)}
          >
            <Trash2Icon />
          </Button>
        </Tooltip>
        {mayHaveSent ? (
          <Button
            variant="default"
            size="lg"
            onClick={() => editAsNewDraft(draft.id)}
            data-edit-as-new=""
          >
            Edit as new message
          </Button>
        ) : (
          <Tooltip
            label="Send"
            side="top"
            shortcut={
              <KbdGroup>
                <Kbd>{MOD}</Kbd>
                <Kbd>↩</Kbd>
              </KbdGroup>
            }
          >
            <Button
              variant="default"
              size="lg"
              onClick={send}
              disabled={draft.status._tag === "submitting"}
              data-send-button=""
            >
              <SendIcon className="size-3.5" />
              {failure === null ? "Send" : "Try again"}
            </Button>
          </Tooltip>
        )}
      </footer>
      {dragging ? (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-lg border-2 border-primary/60 border-dashed bg-primary/8 font-medium text-[13px] text-primary">
          Drop files to attach
        </div>
      ) : null}
    </div>
  );
}

/** The compose window. Closing it keeps the draft in the outbox; nothing typed is lost. */
export function ComposeWindow() {
  const openId = useAtomValue(openDraftIdAtom);
  const drafts = useAtomValue(draftsAtom);
  const draft = openId === null ? undefined : drafts.find((candidate) => candidate.id === openId);
  return (
    <Dialog
      open={draft !== undefined}
      onOpenChange={(open) => {
        if (!open) closeCompose();
      }}
    >
      <DialogPopup className="h-[min(42rem,calc(100vh-3rem))] max-w-3xl" data-compose="">
        {draft === undefined ? null : (
          <>
            <header className="flex h-11 shrink-0 items-center gap-2 border-border border-b pr-2 pl-4">
              <DialogPrimitive.Title className="min-w-0 flex-1 truncate font-semibold text-[13px]">
                {draft.subject.trim() === "" ? TITLES[draft.kind] : draft.subject}
              </DialogPrimitive.Title>
              <Tooltip label="Close and keep draft" shortcut={<Kbd>Esc</Kbd>}>
                <DialogPrimitive.Close
                  render={<Button variant="ghost" size="icon" aria-label="Close" />}
                >
                  <XIcon />
                </DialogPrimitive.Close>
              </Tooltip>
            </header>
            <ComposeBody key={draft.id} draft={draft} />
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
