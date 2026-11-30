import { Atom } from "effect/reactivity";

import { readStored, writeStored } from "../lib/storage";
import { appAtomRegistry } from "../rpc/atomRegistry";

export type PaletteMode = "commands" | "move";

export const paletteAtom = Atom.make<{ readonly open: boolean; readonly mode: PaletteMode }>({
  open: false,
  mode: "commands",
}).pipe(Atom.keepAlive);

export function openPalette(mode: PaletteMode = "commands") {
  appAtomRegistry.set(paletteAtom, { open: true, mode });
}

export function closePalette() {
  appAtomRegistry.update(paletteAtom, (current) => ({ ...current, open: false }));
}

export const shortcutsOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export function setShortcutsOpen(open: boolean) {
  appAtomRegistry.set(shortcutsOpenAtom, open);
}

const SIDEBAR_KEY = "mailbridge:sidebar-collapsed";

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/** Whether the sidebar is folded away. The choice is remembered across launches. */
export const sidebarCollapsedAtom = Atom.make(readStored(SIDEBAR_KEY, false, isBoolean)).pipe(
  Atom.keepAlive,
);

export function toggleSidebar() {
  const collapsed = !appAtomRegistry.get(sidebarCollapsedAtom);
  appAtomRegistry.set(sidebarCollapsedAtom, collapsed);
  writeStored(SIDEBAR_KEY, collapsed);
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

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemScheme(): ColorScheme {
  if (typeof window === "undefined") return "light";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/** The system's light or dark setting. The page's colours follow it in CSS before first paint. */
export const colorSchemeAtom = Atom.make<ColorScheme>(systemScheme()).pipe(Atom.keepAlive);

export function followSystemScheme(): () => void {
  const query = window.matchMedia(DARK_QUERY);
  const apply = () => appAtomRegistry.set(colorSchemeAtom, systemScheme());
  apply();
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}
