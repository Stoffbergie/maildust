import { useState } from "react";

import { freshStartTime, setInboxStart } from "~/state/inboxStart";

import { GatePlate, GateRow, GateScreen, GateStatusCircle, type GateProgress } from "./GateScreen";
import { Button } from "./ui/button";

/**
 * First-run step that starts the inbox from zero (new mail from now on). Old mail stays where it
 * is on the server and remains in Settled and in search. Holds on the checkmark until Continue.
 */
export function DayOneStep({
  conversations,
  confirmed,
  progress = null,
  onConfirmed,
  onContinue,
}: {
  readonly conversations: number | null;
  readonly confirmed: boolean;
  readonly progress?: GateProgress | null;
  readonly onConfirmed: () => void;
  readonly onContinue: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const answer = async (startsAt: string | null, onSaved: () => void) => {
    setSaving(true);
    setProblem(null);
    const failure = await setInboxStart(startsAt);
    setSaving(false);
    if (failure !== null) {
      setProblem(failure);
      return;
    }
    onSaved();
  };

  return (
    <GateScreen
      title="Start from zero"
      lead="Only new mail from now on lands in your inbox. Nothing moves in your accounts and nothing is deleted."
      progress={progress}
    >
      <GatePlate>
        <GateRow>
          <span className="text-ui font-medium text-fg" data-day-one="">
            Inbox
          </span>
          <div className="flex items-center gap-2.5">
            <span className="tabular text-label font-medium text-fg">0</span>
            <GateStatusCircle
              done={confirmed}
              label={confirmed ? "Inbox set to start from zero" : "Inbox not yet reset"}
            />
          </div>
        </GateRow>

        <GateRow>
          <span className="text-ui font-medium text-fg">Settled &amp; search</span>
          <span className="tabular text-label text-secondary">
            {conversations === null
              ? "Existing mail"
              : `${conversations.toLocaleString()} existing`}
          </span>
        </GateRow>
      </GatePlate>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {confirmed ? (
          <Button tone="main" onClick={onContinue} data-continue="">
            Continue
          </Button>
        ) : (
          <>
            <Button
              tone="main"
              disabled={saving}
              onClick={() => void answer(freshStartTime(), onConfirmed)}
              data-start-from-zero=""
            >
              Start from zero
            </Button>
            <Button
              tone="plain"
              disabled={saving}
              onClick={() => void answer(null, onContinue)}
              data-keep-everything=""
            >
              Keep everything
            </Button>
          </>
        )}
      </div>

      {problem === null ? null : (
        <p className="mt-3 text-pretty text-label text-danger" data-day-one-problem="">
          {problem}
        </p>
      )}
    </GateScreen>
  );
}
