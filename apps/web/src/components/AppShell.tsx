import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { handleGlobalKeyDown, handleGlobalKeyUp } from "~/keyboard";
import { toastManager } from "~/lib/toasts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { startAppUpdateSync } from "~/state/appUpdates";
import { openDraftIdAtom, setToastDismisser } from "~/state/compose";
import { startComposingFromMac } from "~/state/composeFromMac";
import { startWarming } from "~/state/warming";
import { startDraftPersistence } from "~/state/draftPersistence";
import { refreshEngineStatus } from "~/state/engine";
import { listStateFamily } from "~/state/lists";
import { createdConnectionAtom } from "~/state/localConnections";
import { localDraftsAtom } from "~/state/localDrafts";
import { scheduledSendsStreamAtom } from "~/state/scheduledSends";
import { engineStatusAtom, mailChangesAtom } from "~/state/mail";
import { enlargedImageAtom } from "~/state/messageView";
import { splitsAtom } from "~/state/places";
import { questionAtom } from "~/state/questions";
import { startReportingWindowKeepAlive } from "~/state/windowKeepAlive";
import { startFollowingMessageLinks } from "~/state/messageLinks";
import { startNotificationBridge } from "~/state/notifications";
import { listKeyFor } from "~/state/scopes";
import { flushDeferredOpen, startKeepingConversationOpen } from "~/state/selection";
import { snippetDialogAtom } from "~/state/snippets";
import { paletteAtom, shortcutsOpenAtom, sidebarCollapsedAtom } from "~/state/ui";

import { EngineGate } from "./EngineGate";
import { LazyMount, lazyNamed } from "./LazyMount";
import { ListPane } from "./list/ListPane";
import { ReaderPane } from "./reader/ReaderPane";
import { Sidebar } from "./sidebar/Sidebar";
import { Toaster } from "./ui/toast";
import { TooltipProvider } from "./ui/tooltip";
import { WindowDrop } from "./WindowDrop";

const LazyComposer = lazyNamed(() => import("./compose/Composer"), "Composer");
const LazyCommandPalette = lazyNamed(() => import("./CommandPalette"), "CommandPalette");
const LazyLocalConnectionDialogs = lazyNamed(
  () => import("./LocalConnectionDialogs"),
  "LocalConnectionDialogs",
);
const LazyQuestionDialog = lazyNamed(() => import("./QuestionDialog"), "QuestionDialog");
const LazyShortcutsDialog = lazyNamed(() => import("./ShortcutsDialog"), "ShortcutsDialog");
const LazySnippetDialog = lazyNamed(() => import("./SnippetDialog"), "SnippetDialog");
const LazyImageViewer = lazyNamed(() => import("./reader/ImageViewer"), "ImageViewer");

function ComposerSlot() {
  useAtomMount(localDraftsAtom);
  useAtomMount(scheduledSendsStreamAtom);
  const openId = useAtomValue(openDraftIdAtom);
  return (
    <LazyMount active={openId !== null}>
      <LazyComposer />
    </LazyMount>
  );
}

function CommandPaletteSlot() {
  const palette = useAtomValue(paletteAtom);
  return (
    <LazyMount active={palette.open}>
      <LazyCommandPalette />
    </LazyMount>
  );
}

function LocalConnectionDialogsSlot() {
  const created = useAtomValue(createdConnectionAtom);
  return (
    <LazyMount active={created !== null}>
      <LazyLocalConnectionDialogs />
    </LazyMount>
  );
}

function QuestionDialogSlot() {
  const question = useAtomValue(questionAtom);
  return (
    <LazyMount active={question !== null}>
      <LazyQuestionDialog />
    </LazyMount>
  );
}

function ShortcutsDialogSlot() {
  const open = useAtomValue(shortcutsOpenAtom);
  return (
    <LazyMount active={open}>
      <LazyShortcutsDialog />
    </LazyMount>
  );
}

function SnippetDialogSlot() {
  const open = useAtomValue(snippetDialogAtom).open;
  return (
    <LazyMount active={open}>
      <LazySnippetDialog />
    </LazyMount>
  );
}

function ImageViewerSlot() {
  const source = useAtomValue(enlargedImageAtom);
  return (
    <LazyMount active={source !== null}>
      <LazyImageViewer />
    </LazyMount>
  );
}

function useAppServices() {
  useEffect(() => startKeepingConversationOpen(), []);
  useEffect(() => startComposingFromMac(), []);
  useEffect(() => startFollowingMessageLinks(), []);
  useEffect(() => startNotificationBridge(), []);
  useEffect(() => startWarming(), []);
  useEffect(() => startReportingWindowKeepAlive(), []);
  useEffect(() => startAppUpdateSync(), []);
  useEffect(() => {
    setToastDismisser((id) => toastManager.close(id));
    void startDraftPersistence();
  }, []);
  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener("keyup", handleGlobalKeyUp);
    window.addEventListener("blur", flushDeferredOpen);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener("keyup", handleGlobalKeyUp);
      window.removeEventListener("blur", flushDeferredOpen);
    };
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
          <ComposerSlot />
          <CommandPaletteSlot />
          <LocalConnectionDialogsSlot />
          <QuestionDialogSlot />
          <ShortcutsDialogSlot />
          <SnippetDialogSlot />
          <WindowDrop />
          <ImageViewerSlot />
        </EngineGate>
      </Toaster>
    </TooltipProvider>
  );
}
