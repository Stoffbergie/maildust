import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import type * as React from "react";

import { pluralize } from "~/lib/utils";
import { FRESH_START_DAYS, freshStartTime, inboxStart, setInboxStart } from "~/state/inboxStart";

import { GateScreen } from "./GateScreen";
import { Button } from "./ui/button";

const RETRY_MILLIS = 1_000;

/**
 * Asks once, after the notification step and only once Mail's store is readable, whether the
 * inbox starts from the last seven days. Old mail stays where it is on the server. Until the
 * saved answer has been read, the app stays behind a blank gate, and a failed read is tried again.
 */
export function DayOneStep({
  storeReadable,
  children,
}: {
  readonly storeReadable: boolean;
  readonly children: React.ReactNode;
}) {
  const loaded = useAtomValue(inboxStart.atom);
  const start = loaded.value;
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (storeReadable) void inboxStart.refresh();
  }, [storeReadable]);
  useEffect(() => {
    if (!storeReadable || start !== null) return;
    const retry = window.setInterval(() => void inboxStart.refresh(), RETRY_MILLIS);
    return () => window.clearInterval(retry);
  }, [storeReadable, start]);
  if (!storeReadable) return children;
  if (start === null) {
    return <div className="app-drag h-full bg-ground" data-gate="" data-day-one-loading="" />;
  }
  if (start.decided) return children;
  const answer = async (startsAt: string | null) => {
    setSaving(true);
    setProblem(await setInboxStart(startsAt));
    setSaving(false);
  };
  return (
    <GateScreen title="Start from zero">
      <p className="text-pretty text-body text-secondary" data-day-one="">
        {start.conversations === null
          ? null
          : `Your inboxes hold ${pluralize(start.conversations, "conversation")}. `}
        Maildust keeps the last {FRESH_START_DAYS} days in the inbox and treats the rest as settled.
      </p>
      <p className="text-pretty text-body text-secondary">
        Nothing moves in your mail accounts, and nothing is deleted. Older mail stays in Settled and
        in search.
      </p>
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
      {problem === null ? null : (
        <p className="text-label text-danger" data-day-one-problem="">
          {problem}
        </p>
      )}
    </GateScreen>
  );
}
