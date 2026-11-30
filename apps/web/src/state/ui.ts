import { Atom } from "effect/reactivity";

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

/** The places panel that slides in from the left. `edge` means the pointer opened it. */
export const navPanelAtom = Atom.make<"closed" | "keyboard" | "edge">("closed").pipe(
  Atom.keepAlive,
);

export function openNavPanel(how: "keyboard" | "edge") {
  appAtomRegistry.set(navPanelAtom, how);
}

export function closeNavPanel() {
  appAtomRegistry.set(navPanelAtom, "closed");
}

export function toggleNavPanel() {
  const open = appAtomRegistry.get(navPanelAtom) !== "closed";
  appAtomRegistry.set(navPanelAtom, open ? "closed" : "keyboard");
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
