import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { handleGlobalKeyDown } from "~/keyboard";
import { startDraftPersistence } from "~/state/draftPersistence";
import { engineStatusAtom, mailChangesAtom } from "~/state/mail";
import { paneWidthsAtom, setColorScheme } from "~/state/ui";

import { CommandPalette } from "./CommandPalette";
import { ComposeWindow } from "./compose/ComposeWindow";
import { EngineGate } from "./EngineGate";
import { MessageList } from "./MessageList";
import { Reader } from "./reader/Reader";
import { ResizeHandle } from "./ResizeHandle";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { Sidebar } from "./Sidebar";
import { Toaster } from "./ui/toast";
import { TooltipProvider } from "./ui/tooltip";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function useSystemTheme() {
  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY);
    const apply = () => setColorScheme(query.matches ? "dark" : "light");
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
}

function useDraftPersistence() {
  useEffect(() => {
    void startDraftPersistence();
  }, []);
}

function useGlobalKeyboard() {
  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);
}

function Panes() {
  const widths = useAtomValue(paneWidthsAtom);
  return (
    <div className="flex h-full min-h-0">
      <aside
        className="relative flex h-full min-h-0 shrink-0 flex-col bg-sidebar"
        style={{ width: widths.sidebar }}
        data-pane="sidebar"
      >
        <Sidebar />
      </aside>
      <ResizeHandle pane="sidebar" />
      <section
        className="relative flex h-full min-h-0 shrink-0 flex-col bg-background"
        style={{ width: widths.list }}
        data-pane="list"
      >
        <MessageList />
      </section>
      <ResizeHandle pane="list" />
      <main className="relative flex h-full min-w-0 flex-1 flex-col bg-reader" data-pane="reader">
        <Reader />
      </main>
    </div>
  );
}

export function AppShell() {
  useSystemTheme();
  useGlobalKeyboard();
  useDraftPersistence();
  useAtomMount(mailChangesAtom);
  useAtomMount(engineStatusAtom);
  return (
    <TooltipProvider delay={500}>
      <Toaster>
        <EngineGate>
          <Panes />
          <ComposeWindow />
          <CommandPalette />
          <ShortcutsDialog />
        </EngineGate>
      </Toaster>
    </TooltipProvider>
  );
}
