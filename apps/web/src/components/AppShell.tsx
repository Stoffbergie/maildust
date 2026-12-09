import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { handleGlobalKeyDown } from "~/keyboard";
import { toastManager } from "~/lib/toasts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { setToastDismisser } from "~/state/compose";
import { startComposingFromMac } from "~/state/composeFromMac";
import { startWarming } from "~/state/warming";
import { startDraftPersistence } from "~/state/draftPersistence";
import { refreshEngineStatus } from "~/state/engine";
import { listStateFamily } from "~/state/lists";
import { engineStatusAtom, mailChangesAtom } from "~/state/mail";
import { splitsAtom } from "~/state/places";
import { startReportingWindowKeepAlive } from "~/state/windowKeepAlive";
import { startFollowingMessageLinks } from "~/state/messageLinks";
import { startNotificationBridge } from "~/state/notifications";
import { listKeyFor } from "~/state/scopes";
import { startKeepingConversationOpen } from "~/state/selection";
import { sidebarCollapsedAtom } from "~/state/ui";

import { CommandPalette } from "./CommandPalette";
import { LocalConnectionDialogs } from "./LocalConnectionDialogs";
import { Composer } from "./compose/Composer";
import { EngineGate } from "./EngineGate";
import { ListPane } from "./list/ListPane";
import { QuestionDialog } from "./QuestionDialog";
import { ReaderPane } from "./reader/ReaderPane";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { Sidebar } from "./sidebar/Sidebar";
import { Toaster } from "./ui/toast";
import { TooltipProvider } from "./ui/tooltip";
import { WindowDrop } from "./WindowDrop";
import { ImageViewer } from "./reader/ImageViewer";

function useAppServices() {
  useEffect(() => startKeepingConversationOpen(), []);
  useEffect(() => startComposingFromMac(), []);
  useEffect(() => startFollowingMessageLinks(), []);
  useEffect(() => startNotificationBridge(), []);
  useEffect(() => startWarming(), []);
  useEffect(() => startReportingWindowKeepAlive(), []);
  useEffect(() => {
    setToastDismisser((id) => toastManager.close(id));
    void startDraftPersistence();
  }, []);
  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);
  useEffect(() => {
    window.addEventListener("focus", refreshEngineStatus);
    return () => window.removeEventListener("focus", refreshEngineStatus);
  }, []);
}

/** Keeps every account's list of the place on screen loaded, so Tab lands on a finished list. */
function useWarmSplits() {
  const splits = useAtomValue(splitsAtom);
  const keys = splits
    .map((split) => listKeyFor({ _tag: "scope", scopeKey: split.scopeKey }))
    .join("\n");
  useEffect(() => {
    if (keys === "") return;
    const unmounts = keys.split("\n").map((key) => appAtomRegistry.mount(listStateFamily(key)));
    return () => {
      for (const unmount of unmounts) unmount();
    };
  }, [keys]);
}

/** Sidebar, list and message on one ground, always all on screen; the sidebar folds away. */
function Panes() {
  const collapsed = useAtomValue(sidebarCollapsedAtom);
  return (
    <div className="flex h-full min-h-0" data-panes="">
      {collapsed ? null : <Sidebar />}
      <ListPane />
      <ReaderPane />
    </div>
  );
}

export function AppShell() {
  useAppServices();
  useWarmSplits();
  useAtomMount(mailChangesAtom);
  useAtomMount(engineStatusAtom);
  return (
    <TooltipProvider delay={450} closeDelay={0} timeout={400}>
      <Toaster>
        <EngineGate>
          <Panes />
          <Composer />
          <CommandPalette />
          <LocalConnectionDialogs />
          <QuestionDialog />
          <ShortcutsDialog />
          <WindowDrop />
          <ImageViewer />
        </EngineGate>
      </Toaster>
    </TooltipProvider>
  );
}
