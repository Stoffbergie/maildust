import type { AccountId } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { readStored, writeStored } from "../lib/storage";
import { appAtomRegistry } from "../rpc/atomRegistry";

export interface PaneWidths {
  readonly sidebar: number;
  readonly list: number;
}

export const PANE_LIMITS = {
  sidebar: { min: 180, max: 340, initial: 224 },
  list: { min: 300, max: 600, initial: 380 },
} as const;

const PANE_WIDTHS_KEY = "mailbridge:pane-widths";
const COLLAPSED_ACCOUNTS_KEY = "mailbridge:collapsed-accounts";

function isPaneWidths(value: unknown): value is PaneWidths {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PaneWidths).sidebar === "number" &&
    typeof (value as PaneWidths).list === "number"
  );
}

function isStringArray(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export const paneWidthsAtom = Atom.make<PaneWidths>(
  readStored(
    PANE_WIDTHS_KEY,
    { sidebar: PANE_LIMITS.sidebar.initial, list: PANE_LIMITS.list.initial },
    isPaneWidths,
  ),
).pipe(Atom.keepAlive);

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function setPaneWidth(pane: keyof PaneWidths, width: number) {
  const limits = PANE_LIMITS[pane];
  appAtomRegistry.update(paneWidthsAtom, (current) => ({
    ...current,
    [pane]: clamp(Math.round(width), limits.min, limits.max),
  }));
}

export function persistPaneWidths() {
  writeStored(PANE_WIDTHS_KEY, appAtomRegistry.get(paneWidthsAtom));
}

export const collapsedAccountsAtom = Atom.make<ReadonlySet<AccountId>>(
  new Set(readStored(COLLAPSED_ACCOUNTS_KEY, [], isStringArray) as ReadonlyArray<AccountId>),
).pipe(Atom.keepAlive);

export function toggleAccountCollapsed(accountId: AccountId) {
  appAtomRegistry.update(collapsedAccountsAtom, (current) => {
    const next = new Set(current);
    if (next.has(accountId)) next.delete(accountId);
    else next.add(accountId);
    writeStored(COLLAPSED_ACCOUNTS_KEY, [...next]);
    return next;
  });
}

export type FocusRegion = "sidebar" | "list" | "reader";

/** Which pane the keyboard drives. The list's selection is drawn in the accent colour only here. */
export const focusRegionAtom = Atom.make<FocusRegion>("list").pipe(Atom.keepAlive);

export function setFocusRegion(region: FocusRegion) {
  if (appAtomRegistry.get(focusRegionAtom) !== region) appAtomRegistry.set(focusRegionAtom, region);
}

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

export type ColorScheme = "light" | "dark";

export const colorSchemeAtom = Atom.make<ColorScheme>(
  typeof document !== "undefined" && document.documentElement.classList.contains("dark")
    ? "dark"
    : "light",
).pipe(Atom.keepAlive);

export function setColorScheme(scheme: ColorScheme) {
  document.documentElement.classList.toggle("dark", scheme === "dark");
  appAtomRegistry.set(colorSchemeAtom, scheme);
}
