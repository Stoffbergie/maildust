import { type Editor, useEditorState } from "@tiptap/react";
import * as DateTime from "effect/DateTime";
import {
  BellIcon,
  BoldIcon,
  ClockIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  PaperclipIcon,
  SendIcon,
  TextQuoteIcon,
  Trash2Icon,
  UnderlineIcon,
} from "lucide-react";
import { useRef } from "react";

import { shortWakeTime } from "~/lib/snoozeWords";
import { cn } from "~/lib/utils";
import {
  type ComposeDraft,
  addFilesToDraft,
  discardDraft,
  draftProblem,
  editAsNewDraft,
  updateDraft,
} from "~/state/compose";
import { attachLatest, canAttachLatest } from "~/state/latestFiles";

import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";
import { claimComposerEscape } from "./composerEscape";
import { SnippetPopover } from "./SnippetPopover";
import { TimePickerPopover } from "./TimePickerPopover";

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
    <Menu
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") claimComposerEscape(details.event);
      }}
    >
      <Tooltip label="Attach" side="top">
        <MenuTrigger
          aria-label="Attach"
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] data-popup-open:bg-soft"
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
  snippetsOpen,
  onSnippetsOpenChange,
  remindOpenedAt,
  onRemindOpenChange,
  sendLaterOpenedAt,
  onSendLaterOpenChange,
  onSend,
  onSchedule,
  sendLabel,
}: {
  readonly draft: ComposeDraft;
  readonly editor: Editor;
  readonly attempted: boolean;
  readonly linkOpen: boolean;
  readonly onLinkOpenChange: (open: boolean) => void;
  readonly snippetsOpen: boolean;
  readonly onSnippetsOpenChange: (open: boolean) => void;
  readonly remindOpenedAt: number | null;
  readonly onRemindOpenChange: (open: boolean) => void;
  readonly sendLaterOpenedAt: number | null;
  readonly onSendLaterOpenChange: (open: boolean) => void;
  readonly onSend: (options: { readonly keepInInbox: boolean }) => void;
  readonly onSchedule: (sendAt: Date) => void;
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
  const hasReminder = draft.remindAt !== undefined && draft.remindAt !== null;
  const reminderTime = hasReminder ? shortWakeTime(new Date(draft.remindAt)) : null;
  const sendBusy = draft.status._tag === "submitting" || draft.status._tag === "scheduled";
  return (
    <div
      className="flex h-toolbar shrink-0 items-center gap-0.5 border-t border-composer-divider px-3"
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
      <IconButton
        label="Link"
        tooltipSide="top"
        active={formats.link || linkOpen}
        onPointerDown={keepFocus}
        onClick={() => onLinkOpenChange(!linkOpen)}
      >
        <LinkIcon {...ICON} />
      </IconButton>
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
      <SnippetPopover
        open={snippetsOpen}
        onOpenChange={onSnippetsOpenChange}
        editor={editor}
        draftText={draft.text}
        disabled={sendBusy || mayHaveSent}
      />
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
          <Tooltip label={shownProblem} side="top">
            <span role="alert" className="truncate text-label text-danger" data-compose-problem="">
              {shownProblem}
            </span>
          </Tooltip>
        )}
      </span>
      <TimePickerPopover
        openedAt={remindOpenedAt}
        onOpenChange={onRemindOpenChange}
        label="Remind if no reply"
        menuId="remind"
        {...(hasReminder
          ? {
              clearLabel: "Remove reminder",
              onClear: () => updateDraft(draft.id, { remindAt: null }),
            }
          : {})}
        onChoose={(when) =>
          updateDraft(draft.id, {
            remindAt: DateTime.formatIso(DateTime.makeUnsafe(when.getTime())),
          })
        }
        tooltipLabel={
          reminderTime === null ? "Remind if no reply" : `Remind if no reply · ${reminderTime}`
        }
        triggerAriaLabel={
          reminderTime === null ? "Remind if no reply" : `Remind if no reply, ${reminderTime}`
        }
        triggerDisabled={sendBusy || mayHaveSent}
        triggerClassName={cn(
          "app-no-drag flex h-icon-button shrink-0 items-center justify-center gap-1.5 rounded-button outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft",
          hasReminder ? "bg-soft px-2.5 text-label text-fg" : "w-icon-button text-icon",
        )}
        triggerDataAttr="data-remind-trigger"
        triggerContent={
          <>
            <BellIcon {...ICON} />
            {reminderTime === null ? null : (
              <span className="tabular max-w-28 truncate">{reminderTime}</span>
            )}
          </>
        }
      />
      <IconButton label="Discard draft" tooltipSide="top" onClick={() => discardDraft(draft.id)}>
        <Trash2Icon {...ICON} />
      </IconButton>
      {mayHaveSent ? null : (
        <TimePickerPopover
          openedAt={sendLaterOpenedAt}
          onOpenChange={onSendLaterOpenChange}
          label="Send later"
          menuId="send-later"
          onChoose={onSchedule}
          tooltipLabel="Send later"
          triggerAriaLabel="Send later"
          triggerDisabled={sendBusy}
          triggerClassName="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft"
          triggerDataAttr="data-send-later-trigger"
          triggerContent={<ClockIcon {...ICON} />}
        />
      )}
      <span className="w-2 shrink-0" />
      {mayHaveSent ? (
        <Button onClick={() => editAsNewDraft(draft.id)} data-edit-as-new="">
          Edit as new message
        </Button>
      ) : (
        <Button
          onClick={(event) => onSend({ keepInInbox: event.altKey })}
          disabled={sendBusy}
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
