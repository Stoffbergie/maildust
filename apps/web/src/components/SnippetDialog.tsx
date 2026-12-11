import { useAtomValue } from "@effect/atom-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { isMac } from "~/lib/utils";
import { showToast } from "~/lib/toasts";
import {
  type ReplySnippet,
  closeSnippetDialog,
  deleteSnippet,
  saveSnippet,
  snippetDialogAtom,
} from "~/state/snippets";

import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "./ui/dialog";
import { ICON } from "./ui/icons";

function SnippetForm({
  editing,
  initialBody,
}: {
  readonly editing: ReplySnippet | null;
  readonly initialBody: string;
}) {
  const [title, setTitle] = useState(editing?.title ?? "");
  const [body, setBody] = useState(editing?.body ?? initialBody);
  const canSave = title.trim() !== "" && body.trim() !== "";

  function submit() {
    if (!canSave) return;
    const saved = saveSnippet({
      ...(editing === null ? {} : { id: editing.id }),
      title,
      body,
    });
    if (saved === null) return;
    closeSnippetDialog();
    showToast({
      title: editing === null ? "Snippet saved" : "Snippet updated",
      description: saved.title,
    });
  }

  return (
    <form
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        const mod = isMac ? event.metaKey : event.ctrlKey;
        if (mod && event.key === "Enter") {
          event.preventDefault();
          submit();
        }
      }}
    >
      <div className="flex flex-col gap-3 px-5 py-4">
        <input
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Snippet name"
          aria-label="Snippet name"
          className="h-9 w-full select-text rounded-button border border-composer-border bg-ground px-3 text-ui text-fg outline-none placeholder:text-secondary focus:border-hairline-strong"
          data-snippet-title-input=""
        />
        <textarea
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Reply text"
          aria-label="Snippet text"
          rows={6}
          className="w-full resize-none select-text rounded-button border border-composer-border bg-ground p-3 text-ui text-fg outline-none placeholder:text-secondary focus:border-hairline-strong"
          data-snippet-body-input=""
        />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-composer-divider px-5 py-3">
        <div>
          {editing === null ? null : (
            <Button
              type="button"
              onClick={() => {
                deleteSnippet(editing.id);
                closeSnippetDialog();
                showToast({ title: "Snippet deleted", description: editing.title });
              }}
              data-snippet-delete=""
            >
              Delete
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" onClick={closeSnippetDialog}>
            Cancel
          </Button>
          <Button type="submit" disabled={!canSave} data-snippet-save="">
            Save snippet
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Quiet dialog to create, edit, or delete a reusable reply snippet. */
export function SnippetDialog() {
  const state = useAtomValue(snippetDialogAtom);
  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) closeSnippetDialog();
      }}
    >
      <DialogPopup className="max-w-lg" data-snippet-dialog="">
        <header className="flex h-field shrink-0 items-center border-b border-composer-divider pr-2 pl-5">
          <DialogTitle className="flex-1 font-medium text-fg">
            {state.editing === null ? "New snippet" : "Edit snippet"}
          </DialogTitle>
          <DialogClose
            aria-label="Close"
            className="flex size-icon-button items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)]"
          >
            <XIcon {...ICON} />
          </DialogClose>
        </header>
        {state.open ? (
          <SnippetForm
            key={state.editing?.id ?? `new-${state.initialBody.length}`}
            editing={state.editing}
            initialBody={state.initialBody}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
