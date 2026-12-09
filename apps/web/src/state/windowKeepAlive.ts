import { appAtomRegistry } from "../rpc/atomRegistry";
import { draftsAtom, openDraftIdAtom } from "./compose";
import { pendingActionsAtom } from "./pending";
import { questionAtom } from "./questions";

/** Tells the desktop shell whenever transient UI work must keep a hidden window alive. */
export function startReportingWindowKeepAlive(): () => void {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return () => undefined;
  let last: boolean | null = null;
  const sync = () => {
    const hasOpenDraft = appAtomRegistry.get(openDraftIdAtom) !== null;
    const hasActiveSend = appAtomRegistry
      .get(draftsAtom)
      .some((draft) => draft.status._tag !== "editing");
    const hasPendingAction = appAtomRegistry
      .get(pendingActionsAtom)
      .some((entry) => entry.confirmedAt === null);
    const hasQuestion = appAtomRegistry.get(questionAtom) !== null;
    const keepAlive = hasOpenDraft || hasActiveSend || hasPendingAction || hasQuestion;
    if (keepAlive === last) return;
    last = keepAlive;
    desktop.reportKeepWindowAlive(keepAlive);
  };
  sync();
  const stopOpenDraft = appAtomRegistry.subscribe(openDraftIdAtom, sync);
  const stopDrafts = appAtomRegistry.subscribe(draftsAtom, sync);
  const stopPending = appAtomRegistry.subscribe(pendingActionsAtom, sync);
  const stopQuestion = appAtomRegistry.subscribe(questionAtom, sync);
  return () => {
    stopOpenDraft();
    stopDrafts();
    stopPending();
    stopQuestion();
  };
}
