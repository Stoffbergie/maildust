import type { ConversationSummary } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { readUiState, writeUiState } from "../lib/uiState";
import { appAtomRegistry } from "../rpc/atomRegistry";

export type PaletteMode =
  | "commands"
  | "move"
  | "blocked"
  | "snippets"
  | "theme"
  | "appearance"
  | "connect"
  | "connections"
  | "connection"
  | "activity";

export const paletteAtom = Atom.make<{
  readonly open: boolean;
  readonly mode: PaletteMode;
  readonly rows: ReadonlyArray<ConversationSummary> | null;
}>({
  open: false,
  mode: "commands",
  rows: null,
}).pipe(Atom.keepAlive);

export function openPalette(
  mode: PaletteMode = "commands",
  rows: ReadonlyArray<ConversationSummary> | null = null,
) {
  appAtomRegistry.set(paletteAtom, { open: true, mode, rows });
}

export function closePalette() {
  appAtomRegistry.update(paletteAtom, (current) => ({ ...current, open: false }));
}

export const shortcutsOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export function setShortcutsOpen(open: boolean) {
  appAtomRegistry.set(shortcutsOpenAtom, open);
}

const SIDEBAR_KEY = "sidebar.collapsed";

/** Whether the sidebar is folded away. The choice is remembered across launches. */
export const sidebarCollapsedAtom = Atom.make(readUiState(SIDEBAR_KEY) === true).pipe(
  Atom.keepAlive,
);

export function toggleSidebar() {
  const collapsed = !appAtomRegistry.get(sidebarCollapsedAtom);
  appAtomRegistry.set(sidebarCollapsedAtom, collapsed);
  writeUiState(SIDEBAR_KEY, collapsed);
}

/** Whether every account is listed in the sidebar, not only the first few. */
export const accountsExpandedAtom = Atom.make(false).pipe(Atom.keepAlive);

export function toggleAccountsExpanded() {
  appAtomRegistry.update(accountsExpandedAtom, (expanded) => !expanded);
}

/** Set after G while the next letter picks where to go. */
export const goPrefixAtom = Atom.make(false).pipe(Atom.keepAlive);

export function setGoPrefix(active: boolean) {
  if (appAtomRegistry.get(goPrefixAtom) !== active) appAtomRegistry.set(goPrefixAtom, active);
}

/** Set while the From list of the draft with this id is open. */
export const fromPickerAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

export function setFromPicker(draftId: string | null) {
  appAtomRegistry.set(fromPickerAtom, draftId);
}

export type ColorScheme = "light" | "dark";

/** Whether the theme the window is painted in has a light or a dark ground. */
export const colorSchemeAtom = Atom.make<ColorScheme>("light").pipe(Atom.keepAlive);

/** Every colour the window is painted in, by variable name: what mail is set in. */
export type PaintedPalette = Readonly<Record<string, string>>;

/** The colours the window is painted in now, which change with any colour, so mail is set again. */
export const paintedPaletteAtom = Atom.make<PaintedPalette>({}).pipe(Atom.keepAlive);
