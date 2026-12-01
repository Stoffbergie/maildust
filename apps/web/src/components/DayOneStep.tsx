import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import type * as React from "react";

import { FRESH_START_DAYS, freshStartTime, inboxStart, setInboxStart } from "~/state/inboxStart";

import { GateScreen } from "./GateScreen";
import { Button } from "./ui/button";

/**
 * Asks once, after the notification step and only once Mail's store is readable, whether the
 * inbox starts from the last seven days. Old mail stays where it is on the server.
 */
export function DayOneStep({
  storeReadable,
  children,
}: {
  readonly storeReadable: boolean;
  readonly children: React.ReactNode;
}) {
  const start = useAtomValue(inboxStart.atom).value;
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!storeReadable || start === null || start.decided) return children;
  const answer = async (startsAt: string | null) => {
    setSaving(true);
    setProblem(await setInboxStart(startsAt));
    setSaving(false);
  };
  return (
    <GateScreen title="Start from zero">
      <p className="text-body text-secondary" data-day-one="">
        Your inboxes hold {start.conversations.toLocaleString()} conversations. Mailbridge keeps the
        last {FRESH_START_DAYS} days in the inbox and treats the rest as settled.
      </p>
      <p className="text-body text-secondary">
        Nothing moves in your mail accounts, and nothing is deleted. Older mail stays in Settled and
        in search.
      </p>
      {problem === null ? null : (
        <p className="text-label text-danger" data-day-one-problem="">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          tone="main"
          disabled={saving}
          onClick={() => void answer(freshStartTime())}
          data-start-from-zero=""
        >
          Start from zero
        </Button>
        <Button
          tone="plain"
          disabled={saving}
          onClick={() => void answer(null)}
          data-keep-everything=""
        >
          Keep everything in the inbox
        </Button>
      </div>
    </GateScreen>
  );
}
