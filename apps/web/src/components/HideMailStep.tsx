import { useState } from "react";

import { runHideAppleMail } from "~/state/engine";
import { finishHideMailStep } from "~/state/hideMailStep";

import {
  AppleMailAppIcon,
  GatePlate,
  GateRow,
  GateScreen,
  GateStatusCircle,
  type GateProgress,
} from "./GateScreen";
import { Button } from "./ui/button";

/** First-run step that puts Apple Mail in the background with no Dock icon, holding until Continue. */
export function HideMailStep({
  mailIsNormalApp,
  progress = null,
}: {
  readonly mailIsNormalApp: boolean;
  readonly progress?: GateProgress | null;
}) {
  const [hiding, setHiding] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = confirmed || !mailIsNormalApp;

  const hideMail = async () => {
    setHiding(true);
    setProblem(null);
    const failure = await runHideAppleMail();
    setHiding(false);
    if (failure !== null) {
      setProblem(failure);
      return;
    }
    setConfirmed(true);
  };

  return (
    <GateScreen
      title="Hide Apple Mail"
      lead="Apple Mail stays running in the background to sync your accounts, with no Dock icon or window."
      progress={progress}
    >
      <GatePlate>
        <GateRow>
          <div className="flex min-w-0 items-center gap-2.5">
            <AppleMailAppIcon />
            <div className="flex min-w-0 flex-col">
              <span className="text-ui font-medium leading-[18px] text-fg">Apple Mail</span>
              <span className="mt-0.5 text-row-meta text-muted">Hide from Dock</span>
            </div>
          </div>
          <GateStatusCircle
            done={done}
            label={done ? "Apple Mail hidden from Dock" : "Apple Mail visible in Dock"}
          />
        </GateRow>
      </GatePlate>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {done ? (
          <Button tone="main" onClick={() => finishHideMailStep("done")} data-continue="">
            Continue
          </Button>
        ) : (
          <>
            <Button tone="main" disabled={hiding} onClick={() => void hideMail()} data-hide-mail="">
              {hiding ? "Hiding…" : "Hide Apple Mail"}
            </Button>
            <Button
              tone="plain"
              disabled={hiding}
              onClick={() => finishHideMailStep("skipped")}
              data-skip=""
            >
              Keep in Dock
            </Button>
          </>
        )}
      </div>

      {problem === null ? null : (
        <p className="mt-3 text-pretty text-label text-danger" data-hide-mail-problem="">
          {problem}
        </p>
      )}
    </GateScreen>
  );
}
