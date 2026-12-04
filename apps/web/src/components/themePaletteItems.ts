import { useAtomValue } from "@effect/atom-react";
import type { ThemeMode } from "@maildust/contracts";
import { themeAppearances } from "@maildust/shared/themePalette";

import {
  chooseAppearance,
  chooseTheme,
  currentThemeState,
  shownThemeAppearance,
  themeStateAtom,
} from "~/state/theme";

const APPEARANCES: ReadonlyArray<{ readonly mode: ThemeMode; readonly title: string }> = [
  { mode: "system", title: "System" },
  { mode: "light", title: "Light" },
  { mode: "dark", title: "Dark" },
];

/** Every theme, built in first, the one shown now marked. The default is always offered. */
export function useThemeItems() {
  useAtomValue(themeStateAtom);
  const state = currentThemeState();
  const shown = state.choice[shownThemeAppearance()];
  return state.themes.map((theme) => {
    const appearances = themeAppearances(theme.file);
    let detail: string | undefined;
    if (theme.id === shown) detail = "current";
    else if (appearances.length === 1) detail = `${appearances[0]} only`;
    return {
      id: `theme:${theme.id}`,
      title: theme.file.name,
      ...(detail === undefined ? {} : { detail }),
      section: "Change theme",
      run: () => void chooseTheme(theme.id),
    };
  });
}

/** System, Light and Dark, the current one marked. */
export function useAppearanceItems() {
  useAtomValue(themeStateAtom);
  const current = currentThemeState().choice.appearance;
  return APPEARANCES.map(({ mode, title }) => ({
    id: `appearance:${mode}`,
    title,
    ...(mode === current ? { detail: "current" } : {}),
    section: "Change appearance",
    run: () => void chooseAppearance(mode),
  }));
}

/** The theme shown now, for the command palette. */
export function currentThemeName(): string {
  const state = currentThemeState();
  const shown = state.choice[shownThemeAppearance()];
  return state.themes.find((theme) => theme.id === shown)?.file.name ?? "Maildust";
}

/** The appearance chosen now, for the command palette. */
export function currentAppearanceName(): string {
  const current = currentThemeState().choice.appearance;
  return APPEARANCES.find((appearance) => appearance.mode === current)?.title ?? "System";
}
