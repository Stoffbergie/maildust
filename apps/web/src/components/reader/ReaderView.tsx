import { useAtomValue } from "@effect/atom-react";
import type { ConversationSummary } from "@mailbridge/contracts";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { conversationReadyAtom } from "~/state/reader";
import { readingAtom } from "~/state/selection";

import { Conversation } from "./Conversation";

/**
 * The open conversation, laid over the list. A newly asked-for conversation replaces the shown
 * one only once it is ready to draw whole, so opening, moving on and going back never show a
 * half-built page; the list underneath keeps its place.
 */
export function ReaderView() {
  const requested = useAtomValue(readingAtom);
  const [shown, setShown] = useState<ConversationSummary | null>(requested);
  const ready = useAtomValue(conversationReadyAtom(requested));
  if (requested !== null && ready && shown !== requested) setShown(requested);
  const open = requested !== null && shown !== null;
  return (
    <section
      aria-label="Conversation"
      aria-hidden={!open}
      inert={!open}
      className={cn(
        "absolute inset-0 overflow-y-auto bg-background will-change-[opacity,translate]",
        open
          ? "visible translate-y-0 opacity-100 [transition:opacity_100ms_var(--ease-out-quick),translate_100ms_var(--ease-out-quick),visibility_0s]"
          : "invisible translate-y-1.5 opacity-0 [transition:opacity_100ms_var(--ease-out-quick),translate_100ms_var(--ease-out-quick),visibility_0s_linear_100ms]",
      )}
      data-reader={open ? "open" : "closed"}
    >
      {shown === null ? null : <Conversation key={shown.conversationId} row={shown} />}
    </section>
  );
}
