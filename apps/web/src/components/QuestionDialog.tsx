import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";
import type * as React from "react";

import { pluralize } from "~/lib/utils";
import { deleteAndBlock, deleteOnly } from "~/state/blocking";
import { revokeConnection } from "~/state/localConnections";
import {
  type DeleteQuestion,
  type Question,
  type RevokeConnectionQuestion,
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

function revokeConnectionWording(question: RevokeConnectionQuestion): Wording {
  const connection = question.connection;
  return {
    title: `Revoke ${connection.name}?`,
    body: "Its token stops working at once. To use Maildust again it needs a new connection.",
    plain: null,
    main: { label: "Revoke", run: () => void revokeConnection(connection) },
  };
}

function wordingFor(question: Question): Wording {
  switch (question._tag) {
    case "delete":
      return deleteWording(question);
    case "unsubscribe":
      return unsubscribeWording(question);
    case "revokeConnection":
      return revokeConnectionWording(question);
  }
}

function QuestionBody({ question }: { readonly question: Question }) {
  const wording = wordingFor(question);
  return (
    <div className="flex flex-col gap-2" data-question={question._tag}>
      <DialogTitle className="text-balance wrap-anywhere text-body font-semibold text-fg">
        {wording.title}
      </DialogTitle>
      {wording.body === null ? null : (
        <DialogDescription className="text-pretty wrap-anywhere text-ui text-fg-read">
          {wording.body}
        </DialogDescription>
      )}
    </div>
  );
}

/**
/** The keys that press a focused button. */
const PRESSING_KEYS = new Set(["Enter", " "]);

/**
 * A question with two real answers and no Cancel: the main answer is the one Enter gives, and
 * clicking outside or Escape leaves everything as it was. Only a fresh press answers it: a key
 * held down since before it opened, its repeats and its release, do nothing.
 */
export function QuestionDialog() {
  const question = useAtomValue(questionAtom);
  const [lastShown, setLastShown] = useState<Question | null>(question);
  if (question !== null && question !== lastShown) setLastShown(question);
  const shown = question ?? lastShown;
  const mainButton = useRef<HTMLButtonElement>(null);
  const pressedHere = useRef<{ readonly question: Question | null; readonly keys: Set<string> }>({
    question: null,
    keys: new Set(),
  });
  const wording = shown === null ? null : wordingFor(shown);
  const keysPressedHere = () => {
    if (pressedHere.current.question !== question) {
      pressedHere.current = { question, keys: new Set() };
    }
    return pressedHere.current.keys;
  };
  const onKeyDownCapture = (event: React.KeyboardEvent) => {
    if (!PRESSING_KEYS.has(event.key)) return;
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    keysPressedHere().add(event.key);
  };
  const onKeyUpCapture = (event: React.KeyboardEvent) => {
    if (!PRESSING_KEYS.has(event.key)) return;
    if (!keysPressedHere().delete(event.key)) event.preventDefault();
  };
  return (
    <Dialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) closeQuestion();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setLastShown(null);
      }}
    >
      <QuestionPopup
        initialFocus={mainButton}
        onKeyDownCapture={onKeyDownCapture}
        onKeyUpCapture={onKeyUpCapture}
        data-question-dialog=""
      >
        {shown === null || wording === null ? null : (
          <>
            <QuestionBody question={shown} />
            <div className="flex flex-wrap justify-end gap-2 pt-5">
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
