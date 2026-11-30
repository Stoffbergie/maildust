import { MAIL_METHODS } from "@mailbridge/contracts";
import type { Editor } from "@tiptap/react";
import * as Exit from "effect/Exit";
import { useEffect } from "react";

import { escapeHtml } from "../lib/html";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { type ComposeDraft, updateDraft } from "./compose";

/**
 * Starts the message with the greeting the user always opens to these people with, such as
 * "Hi Mariam,", when the history leaves no doubt. Only into an empty editor, and only once.
 */
export function useGreeting(draft: ComposeDraft, editor: Editor | null) {
  const wanted = draft.kind !== "forward" && draft.greeted !== true && draft.to.length > 0;
  const draftId = draft.id;
  const to = draft.to;
  useEffect(() => {
    if (!wanted || editor === null || !editor.isEmpty) return;
    let current = true;
    void runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.peopleGreeting]({ to: to.slice(0, 50) }),
      ),
    ).then((exit) => {
      if (!current || Exit.isFailure(exit)) return;
      const greeting = exit.value.greeting;
      if (greeting === null || editor.isDestroyed || !editor.isEmpty) return;
      updateDraft(draftId, { greeted: true });
      editor.commands.setContent(`<p>${escapeHtml(greeting.text)}</p><p></p>`, {
        emitUpdate: true,
      });
      if (editor.isFocused) editor.commands.focus("end");
    });
    return () => {
      current = false;
    };
  }, [wanted, editor, to, draftId]);
}
