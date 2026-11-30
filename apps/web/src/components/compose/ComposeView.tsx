import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { type ComposeDraft, closeCompose, draftsAtom, openDraftIdAtom } from "~/state/compose";

import { Keys } from "../ui/kbd";
import { ComposeForm } from "./ComposeForm";

const TITLES: Record<ComposeDraft["kind"], string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

/**
 * A message being written, in the main column in place of the list. Escape returns to where the
 * person was and keeps the draft in the outbox.
 */
export function ComposeView() {
  const openId = useAtomValue(openDraftIdAtom);
  const drafts = useAtomValue(draftsAtom);
  const requested = openId === null ? undefined : drafts.find((draft) => draft.id === openId);
  const [lastShown, setLastShown] = useState<ComposeDraft | undefined>(requested);
  if (requested !== undefined && requested !== lastShown) setLastShown(requested);
  const open = requested !== undefined;
  const shown = requested ?? lastShown;
  return (
    <section
      aria-label="Write"
      aria-hidden={!open}
      inert={!open}
      className={cn(
        "absolute inset-0 overflow-y-auto bg-background",
        open
          ? "visible translate-y-0 opacity-100 [transition:opacity_100ms_var(--ease-out-quick),translate_100ms_var(--ease-out-quick),visibility_0s]"
          : "invisible translate-y-1.5 opacity-0 [transition:opacity_100ms_var(--ease-out-quick),translate_100ms_var(--ease-out-quick),visibility_0s_linear_100ms]",
      )}
      data-compose-view={open ? "open" : "closed"}
    >
      {shown === undefined ? null : (
        <div className="mx-auto w-full max-w-[720px] px-6 pt-6 pb-24">
          <header className="mb-5 flex items-baseline justify-between gap-4">
            <h2 className="font-semibold text-[15px]">{TITLES[shown.kind]}</h2>
            <button
              type="button"
              onClick={closeCompose}
              className="flex items-center gap-2 text-[13px] text-muted-foreground hover:text-foreground"
            >
              <Keys keys={["Esc"]} /> close, keep the draft
            </button>
          </header>
          <ComposeForm key={shown.id} draft={shown} variant="page" />
        </div>
      )}
    </section>
  );
}
