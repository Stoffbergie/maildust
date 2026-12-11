import { useAtomValue } from "@effect/atom-react";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import type { EditorState } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { EllipsisIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { cn, formatFileSize, isMac } from "~/lib/utils";
import {
  type ComposeDraft,
  addFilesToDraft,
  composerFocusAtom,
  draftProblem,
  readDraft,
  removeAttachment,
  scheduleDraftSend,
  sendDraft,
  updateDraft,
  settlesOnSend,
} from "~/state/compose";
import { loadCorrespondents } from "~/state/correspondents";
import { useGreeting } from "~/state/greeting";
import { attachLatest } from "~/state/latestFiles";
import { concernsBeforeSend } from "~/state/preSend";
import { guardedRecipients, senderVerdict, useSenderGuard } from "~/state/senderGuard";
import { useUsualCompanions } from "~/state/usualCompanions";
import { takeTypeAhead } from "~/state/typeAhead";
import { fromPickerAtom, setFromPicker } from "~/state/ui";

import { FileTypeIcon } from "../reader/Attachments";
import { LinkAddressBar } from "../reader/LinkStatus";
import { HtmlFrame } from "../reader/MessageBody";
import { AddressField } from "./AddressField";
import { ComposerToolbar } from "./ComposerToolbar";
import { DragSelectionPastEdge, pressBesideText } from "./dragSelectionPastEdge";
import { FieldRow } from "./FieldRow";
import { FromField } from "./FromField";
import { LinkCard } from "./LinkCard";
import { SignaturePreview } from "./SignaturePreview";
import { pasteInSurroundingStyle } from "./smartPaste";
import { UsualCompanions } from "./UsualCompanions";
import { WebAndMailLink } from "./webAndMailLink";

function isSendShortcut(event: KeyboardEvent | React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.key === "Enter";
}

function isLatestFileShortcut(event: KeyboardEvent | React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (!mod || !event.shiftKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "s") return "screenshot" as const;
  if (key === "d") return "download" as const;
  return null;
}

/** The specific concerns found when Send was pressed, for the draft as it was then. */
interface ShownConcerns {
  readonly forDraft: ComposeDraft;
  readonly list: ReadonlyArray<string>;
}

/** What is worth a second look before sending, in a few words, with Send anyway one step away. */
function ConcernsStrip({ concerns }: { readonly concerns: ReadonlyArray<string> }) {
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-col gap-1 border-t border-composer-divider px-5 pt-3 pb-3"
      data-compose-concerns=""
    >
      {concerns.map((concern) => (
        <p key={concern} className="text-pretty text-label text-fg-read">
          {concern}
        </p>
      ))}
    </div>
  );
}

function isSenderShortcut(event: React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.shiftKey && event.key.toLowerCase() === "f";
}

function isRemindShortcut(event: React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "h";
}

function isSendLaterShortcut(event: React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "l";
}

function isSnippetShortcut(event: KeyboardEvent | React.KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && !event.shiftKey && !event.altKey && event.key === ";";
}

function isLinkShortcut(event: KeyboardEvent) {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && !event.shiftKey && event.key.toLowerCase() === "k";
}

interface LinkCardRequest {
  readonly serial: number;
  readonly focusAddress: boolean;
}

let linkCardSerial = 0;

function openLinkCard(focusAddress: boolean): LinkCardRequest {
  linkCardSerial += 1;
  return { serial: linkCardSerial, focusAddress };
}

function isInLink(state: EditorState, position: number): boolean {
  const linkType = state.schema.marks.link;
  if (linkType === undefined) return false;
  return linkType.isInSet(state.doc.resolve(position).marks()) !== undefined;
}

function linkUnder(target: EventTarget): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest("a[href]")?.getAttribute("href") ?? null;
}

function hasTextBesideFiles(clipboard: DataTransfer, files: ReadonlyArray<File>): boolean {
  const plainText = clipboard.getData("text/plain").trim();
  const htmlText = clipboard
    .getData("text/html")
    .replace(/<[^>]*>/g, "")
    .trim();
  const fileNames = files.map((file) => file.name.trim()).join("\n");
  const plainLines = plainText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
  const plainIsFileNames = plainLines === fileNames;
  return (plainText !== "" && !plainIsFileNames) || htmlText !== "";
}

function quotedWords(kind: ComposeDraft["kind"], author: string, partial: boolean): string {
  if (kind === "forward") return "The forwarded message is included below";
  if (partial) return `The part of ${author}'s message you selected is included below`;
  return `${author}'s message is included below`;
}

/** The message being answered, folded behind a small control but sent with the reply. */
function QuotedFold({ draft }: { readonly draft: ComposeDraft }) {
  const [open, setOpen] = useState(false);
  if (draft.quoted === null) return null;
  const author = draft.quoted.author ?? "The original";
  const words = quotedWords(draft.kind, author, draft.quoted.partial === true);
  return (
    <div className="flex flex-col gap-4 pt-1.5" data-quoted={open ? "open" : "folded"}>
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Hide the included message" : "Show the included message"}
          onClick={() => setOpen(!open)}
          className="relative flex h-5 w-8.5 shrink-0 items-center justify-center rounded-full border border-pill-border text-icon transition-[scale,color] duration-120 ease-(--ease-out-quick) before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] hover:text-fg active:[scale:var(--motion-press-icon-scale)]"
        >
          <EllipsisIcon size={14} strokeWidth={2.2} />
        </button>
        <span className="min-w-0 wrap-anywhere text-secondary">{words}</span>
      </div>
      {open ? <HtmlFrame html={draft.quoted.html} foldQuotes={false} /> : null}
    </div>
  );
}

function ComposeAttachments({ draft }: { readonly draft: ComposeDraft }) {
  if (draft.attachments.length === 0 && draft.pendingAttachments === 0) return null;
  return (
    <div className="flex flex-wrap gap-2.5 pt-1.5" data-compose-attachments="">
      {draft.attachments.map((attachment) => (
        <span
          key={attachment.id}
          className="group/file flex h-attachment max-w-[min(20rem,100%)] items-center gap-2.5 rounded-row bg-chip pr-3.5 pl-2.75"
        >
          <FileTypeIcon mimeType={attachment.mimeType} />
          <span className="min-w-0 truncate text-fg-body" title={attachment.fileName}>
            {attachment.fileName}
          </span>
          <span className="relative flex shrink-0 items-center justify-end">
            <span className="tabular text-meta text-secondary group-hover/file:invisible">
              {formatFileSize(attachment.size)}
            </span>
            <button
              type="button"
              aria-label={`Remove ${attachment.fileName}`}
              onClick={() => removeAttachment(draft.id, attachment.id)}
              className="invisible absolute -right-1.5 flex size-7 items-center justify-center rounded-button text-icon transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) before:absolute before:-inset-1 before:content-[''] hover:bg-send hover:text-fg focus-visible:visible group-hover/file:visible active:[scale:var(--motion-press-icon-scale)]"
            >
              <XIcon size={14} strokeWidth={2.2} />
            </button>
          </span>
        </span>
      ))}
      {draft.pendingAttachments > 0 ? (
        <span className="flex h-attachment items-center text-secondary">
          Adding {draft.pendingAttachments === 1 ? "a file" : `${draft.pendingAttachments} files`}…
        </span>
      ) : null}
    </div>
  );
}

/**
 * A draft together with the history of its recipients, for the checks before sending. The
 * history is asked for again if the draft changed while it was on its way, so the two always
 * belong together.
 */
async function draftWithHistory(draftId: string) {
  let draft = readDraft(draftId);
  while (draft !== undefined) {
    const history = await loadCorrespondents(guardedRecipients(draft));
    const now = readDraft(draftId);
    if (now === draft) return { draft, history };
    draft = now;
  }
  return null;
}

function sendLabelFor(concernsShown: boolean, keepingInInbox: boolean): string {
  if (concernsShown) return "Send anyway";
  if (keepingInInbox) return "Send and keep in the inbox";
  return "Send";
}

function wantsRecipientsFirst(draft: ComposeDraft): boolean {
  return draft.kind === "forward" || draft.to.length + draft.cc.length + draft.bcc.length === 0;
}

/**
 * The composer: To, From and Subject as lines, the message in a rich text editor, then the
 * format bar with Send. The same form serves a new message, a reply, reply all and forward.
 */
export function ComposeForm({ draft }: { readonly draft: ComposeDraft }) {
  const [attempted, setAttempted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.showCcBcc);
  const [showBcc, setShowBcc] = useState(draft.bcc.length > 0);
  const [focusField, setFocusField] = useState<"cc" | "bcc" | null>(null);
  const [linkCard, setLinkCard] = useState<LinkCardRequest | null>(null);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [remindOpenedAt, setRemindOpenedAt] = useState<number | null>(null);
  const [sendLaterOpenedAt, setSendLaterOpenedAt] = useState<number | null>(null);
  const [hoveredLink, setHoveredLink] = useState<string | null>(null);
  const [concerns, setConcerns] = useState<ShownConcerns | null>(null);
  const [altHeld, setAltHeld] = useState(false);
  const toInput = useRef<HTMLInputElement>(null);
  const guard = useSenderGuard(draft);
  const companions = useUsualCompanions([...draft.to, ...draft.cc, ...draft.bcc]);
  const shownConcerns = concerns !== null && concerns.forDraft === draft ? concerns.list : null;
  const settles = settlesOnSend(draft);
  const handledFocus = useRef(0);
  const focusRequest = useAtomValue(composerFocusAtom);
  const pickerOpen = useAtomValue(fromPickerAtom) === draft.id;
  const draftId = draft.id;
  const closeLinkCard = useCallback(() => setLinkCard(null), []);

  async function send(options: { readonly keepInInbox: boolean } = { keepInInbox: false }) {
    setAttempted(true);
    const asked = readDraft(draftId);
    if (asked === undefined || draftProblem(asked) !== null) return;
    const alreadyWarned = concerns !== null && concerns.forDraft === asked;
    if (!alreadyWarned) {
      const checked = await draftWithHistory(draftId);
      if (checked === null || draftProblem(checked.draft) !== null) return;
      const verdict = senderVerdict(checked.draft, checked.history);
      const found = concernsBeforeSend(checked.draft, checked.history, verdict);
      if (found.length > 0) {
        setConcerns({ forDraft: checked.draft, list: found });
        return;
      }
    }
    updateDraft(draftId, { settleOnSend: settlesOnSend(asked) && !options.keepInInbox });
    void sendDraft(draftId);
  }

  async function schedule(sendAt: Date) {
    setAttempted(true);
    const asked = readDraft(draftId);
    if (asked === undefined || draftProblem(asked) !== null) return;
    await scheduleDraftSend(draftId, sendAt);
  }

  const latestSend = useRef(send);
  useLayoutEffect(() => {
    latestSend.current = send;
  });

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: false,
          codeBlock: false,
          horizontalRule: false,
          strike: false,
          code: false,
          link: false,
        }),
        Placeholder.configure({
          placeholder: draft.kind === "forward" ? "Add a note" : "Write your message",
        }),
        WebAndMailLink,
        DragSelectionPastEdge,
      ],
      content: draft.html === "" ? draft.initialHtml : draft.html,
      editorProps: {
        attributes: {
          "aria-label": "Message",
          "data-compose-editor": "",
        },
        transformPastedHTML: pasteInSurroundingStyle,
        handlePaste: (_view, event) => {
          const clipboard = event.clipboardData;
          if (clipboard === null || clipboard.files.length === 0) return false;
          const files = [...clipboard.files];
          void addFilesToDraft(draft.id, files);
          if (hasTextBesideFiles(clipboard, files)) return false;
          event.preventDefault();
          return true;
        },
        handleKeyDown: (_view, event) => {
          if (isSendShortcut(event)) {
            event.preventDefault();
            void latestSend.current({ keepInInbox: event.shiftKey });
            return true;
          }
          if (isLinkShortcut(event)) {
            event.preventDefault();
            setLinkCard(openLinkCard(true));
            return true;
          }
          if (isSnippetShortcut(event)) {
            event.preventDefault();
            setSnippetsOpen(true);
            return true;
          }
          return false;
        },
        handleClick: (view, position, event) => {
          const plainClick = event.button === 0 && !event.shiftKey && !event.metaKey;
          if (!plainClick || !isInLink(view.state, position)) return false;
          window.setTimeout(() => setLinkCard(openLinkCard(false)));
          return false;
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
    if (focusRequest.draftId !== draft.id || focusRequest.serial === handledFocus.current) return;
    handledFocus.current = focusRequest.serial;
    const typed = takeTypeAhead();
    if (wantsRecipientsFirst(draft) && typed === "") {
      toInput.current?.focus();
      return;
    }
    editor.commands.focus("end");
    if (typed !== "") editor.commands.insertContent(typed);
  }, [editor, focusRequest, draft]);

  useGreeting(draft, editor);

  const wasPickerOpen = useRef(pickerOpen);
  useEffect(() => {
    if (wasPickerOpen.current && !pickerOpen) editor?.commands.focus();
    wasPickerOpen.current = pickerOpen;
  }, [pickerOpen, editor]);

  useEffect(() => {
    const clearAlt = () => setAltHeld(false);
    window.addEventListener("blur", clearAlt);
    return () => window.removeEventListener("blur", clearAlt);
  }, []);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      data-compose={draft.kind}
      onKeyDown={(event) => {
        if (event.key === "Alt") setAltHeld(true);
        if (event.defaultPrevented) return;
        if (isSendShortcut(event)) {
          event.preventDefault();
          void send({ keepInInbox: event.shiftKey });
          return;
        }
        const latest = isLatestFileShortcut(event);
        if (latest !== null) {
          event.preventDefault();
          void attachLatest(draft.id, latest);
          return;
        }
        if (isSenderShortcut(event)) {
          event.preventDefault();
          setFromPicker(draft.id);
          return;
        }
        if (isRemindShortcut(event)) {
          event.preventDefault();
          setRemindOpenedAt(Date.now());
          return;
        }
        if (isSendLaterShortcut(event)) {
          event.preventDefault();
          setSendLaterOpenedAt(Date.now());
          return;
        }
        if (isSnippetShortcut(event)) {
          event.preventDefault();
          setSnippetsOpen(true);
        }
      }}
      onKeyUp={(event) => {
        if (event.key === "Alt") setAltHeld(false);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setAltHeld(false);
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
      <AddressField
        label="To"
        addresses={draft.to}
        inputRef={toInput}
        onChange={(to) => updateDraft(draft.id, { to })}
        extra={
          <UsualCompanions
            people={companions}
            onAdd={(person) => updateDraft(draft.id, { to: [...draft.to, person] })}
          />
        }
        trailing={
          <span className="flex h-chip shrink-0 items-center gap-3">
            {showCc ? null : (
              <button
                type="button"
                onClick={() => {
                  setShowCc(true);
                  setFocusField("cc");
                  updateDraft(draft.id, { showCcBcc: true });
                }}
                className="-mx-1.5 rounded-button px-1.5 py-1 text-secondary transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft hover:text-fg active:[scale:var(--motion-press-scale)]"
              >
                Cc
              </button>
            )}
            {showBcc ? null : (
              <button
                type="button"
                onClick={() => {
                  setShowBcc(true);
                  setFocusField("bcc");
                }}
                className="-mx-1.5 rounded-button px-1.5 py-1 text-secondary transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft hover:text-fg active:[scale:var(--motion-press-scale)]"
              >
                Bcc
              </button>
            )}
          </span>
        }
      />
      {showCc ? (
        <AddressField
          label="Cc"
          addresses={draft.cc}
          autoFocus={focusField === "cc"}
          onChange={(cc) => updateDraft(draft.id, { cc })}
        />
      ) : null}
      {showBcc ? (
        <AddressField
          label="Bcc"
          addresses={draft.bcc}
          autoFocus={focusField === "bcc"}
          onChange={(bcc) => updateDraft(draft.id, { bcc })}
        />
      ) : null}
      <FromField draft={draft} warning={guard.verdict?.warning ?? null} />
      <FieldRow label="Subject">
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
          className="h-8 min-w-0 flex-1 select-text bg-transparent font-medium text-fg outline-none"
        />
      </FieldRow>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
          data-compose-body=""
        >
          <div
            className="flex min-h-editor cursor-text flex-col gap-4 px-5 pt-5.5 pb-7"
            onMouseDown={(event) => {
              if (editor === null || event.button !== 0) return;
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              pressBesideText(editor.view, event.nativeEvent);
            }}
          >
            <EditorContent
              editor={editor}
              onMouseOver={(event) => setHoveredLink(linkUnder(event.target))}
              onMouseLeave={() => setHoveredLink(null)}
            />
            <SignaturePreview accountId={draft.accountId} />
            <QuotedFold draft={draft} />
            <ComposeAttachments draft={draft} />
          </div>
        </div>
        {hoveredLink === null || linkCard !== null ? null : (
          <LinkAddressBar
            address={hoveredLink}
            className="bottom-3 left-5 max-w-[calc(100%-40px)]"
          />
        )}
      </div>
      {editor === null || linkCard === null ? null : (
        <LinkCard
          key={linkCard.serial}
          editor={editor}
          focusAddress={linkCard.focusAddress}
          onClose={closeLinkCard}
        />
      )}
      {shownConcerns === null ? null : <ConcernsStrip concerns={shownConcerns} />}
      {editor === null ? null : (
        <ComposerToolbar
          draft={draft}
          editor={editor}
          attempted={attempted}
          linkOpen={linkCard !== null}
          onLinkOpenChange={(open) => setLinkCard(open ? openLinkCard(true) : null)}
          snippetsOpen={snippetsOpen}
          onSnippetsOpenChange={setSnippetsOpen}
          remindOpenedAt={remindOpenedAt}
          onRemindOpenChange={(open) => setRemindOpenedAt(open ? Date.now() : null)}
          sendLaterOpenedAt={sendLaterOpenedAt}
          onSendLaterOpenChange={(open) => setSendLaterOpenedAt(open ? Date.now() : null)}
          onSend={send}
          onSchedule={(sendAt) => void schedule(sendAt)}
          sendLabel={sendLabelFor(shownConcerns !== null, altHeld && settles)}
        />
      )}
      <div
        aria-hidden={!dragging}
        className={cn(
          "pointer-events-none absolute inset-2 flex items-center justify-center rounded-clip border-2 border-hairline-strong border-dashed bg-composer/90 text-secondary transition-opacity duration-150 ease-(--ease-out-quick)",
          dragging ? "opacity-100" : "opacity-0",
        )}
      >
        Drop files to attach them
      </div>
    </div>
  );
}
