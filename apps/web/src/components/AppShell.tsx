import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { handleGlobalKeyDown } from "~/keyboard";
import { toastManager } from "~/lib/toasts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openDraftIdAtom, setReplyOpener, setToastDismisser } from "~/state/compose";
import { startDraftPersistence } from "~/state/draftPersistence";
import { listStateFamily } from "~/state/lists";
import { engineStatusAtom, mailChangesAtom } from "~/state/mail";
import { splitsAtom } from "~/state/places";
import { listKeyFor } from "~/state/scopes";
import { searchAtom } from "~/state/search";
import { openConversation, readingAtom } from "~/state/selection";
import { followSystemScheme } from "~/state/ui";

import { CommandPalette } from "./CommandPalette";
import { ComposeView } from "./compose/ComposeView";
import { ConversationList } from "./ConversationList";
import { EngineGate } from "./EngineGate";
import { HintBar } from "./HintBar";
import { NavPanel } from "./NavPanel";
import { ReaderView } from "./reader/ReaderView";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { SearchChips, TopBar } from "./TopBar";
import { Toaster } from "./ui/toast";
import { TooltipProvider } from "./ui/tooltip";

function useSystemTheme() {
  useEffect(() => followSystemScheme(), []);
}

function useDraftPersistence() {
  useEffect(() => {
    setToastDismisser((id) => toastManager.close(id));
    setReplyOpener((draft) => {
      if (draft.conversationRow !== null) openConversation(draft.conversationRow);
    });
    void startDraftPersistence();
  }, []);
}

function useGlobalKeyboard() {
  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);
}

/** Keeps every split of the place on screen loaded, so Tab lands on a finished list. */
function useWarmSplits() {
  const splits = useAtomValue(splitsAtom);
  const keys = splits.map((split) => listKeyFor({ _tag: "scope", scopeKey: split.scopeKey })).join("\n");
  useEffect(() => {
    if (keys === "") return;
    const unmounts = keys.split("\n").map((key) => appAtomRegistry.mount(listStateFamily(key)));
    return () => {
      for (const unmount of unmounts) unmount();
    };
  }, [keys]);
}

function MainColumn() {
  const reading = useAtomValue(readingAtom) !== null;
  const composing = useAtomValue(openDraftIdAtom) !== null;
  const searching = useAtomValue(searchAtom).active;
  const listCovered = reading || composing;
  return (
    <main className="relative min-h-0 flex-1">
      <div
        className="absolute inset-0 flex flex-col"
        aria-hidden={listCovered}
        inert={listCovered}
        data-list-layer=""
      >
        {searching ? <SearchChips /> : null}
        <ConversationList />
      </div>
      <ReaderView />
      <ComposeView />
    </main>
  );
}

export function AppShell() {
  useSystemTheme();
  useGlobalKeyboard();
  useDraftPersistence();
  useWarmSplits();
  useAtomMount(mailChangesAtom);
  useAtomMount(engineStatusAtom);
  return (
    <TooltipProvider delay={500}>
      <Toaster>
        <EngineGate>
          <div className="flex h-full min-h-0 flex-col">
            <TopBar />
            <MainColumn />
            <HintBar />
          </div>
          <NavPanel />
          <CommandPalette />
          <ShortcutsDialog />
        </EngineGate>
      </Toaster>
    </TooltipProvider>
  );
}
