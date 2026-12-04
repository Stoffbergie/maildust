import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { type ComposeDraft, closeCompose, draftsAtom, openDraftIdAtom } from "~/state/compose";
import { localDraftsAtom } from "~/state/localDrafts";

import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ComposeForm } from "./ComposeForm";

const TITLES: Record<ComposeDraft["kind"], string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

/**
 * The one composer window, over the app faded to a third of its strength. It serves a new
 * message, reply, reply all and forward alike. Escape or a click outside closes it and keeps the
 * draft.
 */
export function Composer() {
  useAtomMount(localDraftsAtom);
  const openId = useAtomValue(openDraftIdAtom);
  const drafts = useAtomValue(draftsAtom);
  const requested = openId === null ? undefined : drafts.find((draft) => draft.id === openId);
  const [lastShown, setLastShown] = useState<ComposeDraft | undefined>(requested);
  if (requested !== undefined && requested !== lastShown) setLastShown(requested);
  const shown = requested ?? lastShown;
  return (
    <Dialog
      open={requested !== undefined}
      onOpenChange={(open) => {
        if (!open) closeCompose();
      }}
    >
      <DialogPopup data-composer={requested === undefined ? "closed" : "open"}>
        {shown === undefined ? null : (
          <>
            <DialogTitle className="sr-only">{TITLES[shown.kind]}</DialogTitle>
            <ComposeForm key={shown.id} draft={shown} />
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
