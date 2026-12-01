import { useAtomValue } from "@effect/atom-react";
import { useRef } from "react";

import { pluralize } from "~/lib/utils";
import { deleteAndBlock, deleteOnly } from "~/state/blocking";
import {
  type DeleteQuestion,
  type Question,
  type UnsubscribeQuestion,
  closeQuestion,
  questionAtom,
} from "~/state/questions";
import { unsubscribeAndSettle, unsubscribeOnly } from "~/state/unsubscribe";

import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogTitle, QuestionPopup } from "./ui/dialog";

interface Answer {
  readonly label: string;
  readonly run: () => void;
}

interface Wording {
  readonly title: string;
  readonly body: string | null;
  readonly plain: Answer | null;
  readonly main: Answer;
}

function timesWords(count: number): string {
  if (count === 1) return "once";
  return `${count.toLocaleString()} times`;
}

function deleteWording(question: DeleteQuestion): Wording {
  const count = question.rows.length;
  const title = count === 1 ? "Delete this email?" : `Delete ${count.toLocaleString()} emails?`;
  const remove = { label: "Delete", run: () => deleteOnly(question) };
  const sender = question.blockable;
  if (sender === null) return { title, body: null, plain: null, main: remove };
  const blocking = `Blocking ${sender.name} means ${sender.address} cannot reach you again, and their other mail in your inbox is settled.`;
  const history =
    sender.timesEmailed > 0
      ? ` You have emailed ${sender.name} ${timesWords(sender.timesEmailed)}.`
      : "";
  return {
    title,
    body: `${blocking}${history}`,
    plain: remove,
    main: { label: "Delete and block", run: () => void deleteAndBlock(question) },
  };
}

function unsubscribeWording(question: UnsubscribeQuestion): Wording {
  const others = question.others.length;
  const body =
    others === 0
      ? "Settling also takes this email out of your inbox."
      : `Settling also takes this email and ${pluralize(others, "other")} from them out of your inbox.`;
  return {
    title: `Unsubscribe from ${question.senderName}?`,
    body,
    plain: { label: "Unsubscribe", run: () => void unsubscribeOnly(question) },
    main: { label: "Unsubscribe and settle", run: () => void unsubscribeAndSettle(question) },
  };
}

function wordingFor(question: Question): Wording {
  switch (question._tag) {
    case "delete":
      return deleteWording(question);
    case "unsubscribe":
      return unsubscribeWording(question);
  }
}

function QuestionBody({ question }: { readonly question: Question }) {
  const wording = wordingFor(question);
  return (
    <div className="flex flex-col gap-2" data-question={question._tag}>
      <DialogTitle className="text-body font-semibold text-fg">{wording.title}</DialogTitle>
      {wording.body === null ? null : (
        <DialogDescription className="text-ui text-fg-read">{wording.body}</DialogDescription>
      )}
    </div>
  );
}

/**
 * A question with two real answers and no Cancel: the main answer is the one Enter gives, and
 * clicking outside or Escape leaves everything as it was.
 */
export function QuestionDialog() {
  const question = useAtomValue(questionAtom);
  const mainButton = useRef<HTMLButtonElement>(null);
  const wording = question === null ? null : wordingFor(question);
  return (
    <Dialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) closeQuestion();
      }}
    >
      <QuestionPopup initialFocus={mainButton} data-question-dialog="">
        {question === null || wording === null ? null : (
          <>
            <QuestionBody question={question} />
            <div className="flex justify-end gap-2 pt-5">
              {wording.plain === null ? null : (
                <Button onClick={wording.plain.run} data-answer="plain">
                  {wording.plain.label}
                </Button>
              )}
              <Button ref={mainButton} tone="main" onClick={wording.main.run} data-answer="main">
                {wording.main.label}
              </Button>
            </div>
          </>
        )}
      </QuestionPopup>
    </Dialog>
  );
}
