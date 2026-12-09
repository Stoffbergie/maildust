import { Atom } from "effect/reactivity";

import { isDesktop } from "../lib/desktop";
import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";

const STEP_KEY = "setup.hideMail";

export type HideMailStepOutcome = "done" | "skipped";

export interface HideMailStepState {
  readonly finished: boolean;
}

function wasFinished(): boolean {
  const stored = readUiState(STEP_KEY);
  return stored === "done" || stored === "skipped";
}

/** The first-run step that puts Apple Mail in the background with no Dock icon, desktop only. */
export const hideMailStepAtom = Atom.make<HideMailStepState>({
  finished: wasFinished(),
}).pipe(Atom.keepAlive);

export function needsHideMailStep(step: HideMailStepState): boolean {
  return isDesktop() && !step.finished;
}

export function finishHideMailStep(outcome: HideMailStepOutcome): void {
  writeUiState(STEP_KEY, outcome);
  appAtomRegistry.set(hideMailStepAtom, { finished: true });
}
