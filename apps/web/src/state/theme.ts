import type { ThemeAppearance } from "@maildust/contracts";
import { BUILT_IN_THEMES, DEFAULT_THEME_ID } from "@maildust/shared/builtInThemes";
import { THEME_TOKENS, type ThemePaint, paintTheme } from "@maildust/shared/themePalette";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { colorSchemeAtom } from "./ui";

const DARK_QUERY = "(prefers-color-scheme: dark)";

let paletteSheet: CSSStyleSheet | null = null;

function systemAppearance(): ThemeAppearance {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function paletteRule(paint: ThemePaint): string {
  const declarations = THEME_TOKENS.map((token) => `--${token}:${paint.tokens[token]}`);
  return `:root{color-scheme:${paint.tone};${declarations.join(";")}}`;
}

/** Paints the window in a theme's colours: every token, and the tone the page and mail follow. */
function applyPaint(themeId: string, paint: ThemePaint) {
  if (paletteSheet === null) {
    paletteSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, paletteSheet];
  }
  paletteSheet.replaceSync(paletteRule(paint));
  const root = document.documentElement;
  root.dataset.theme = themeId;
  root.dataset.appearance = paint.tone;
  if (appAtomRegistry.get(colorSchemeAtom) !== paint.tone) {
    appAtomRegistry.set(colorSchemeAtom, paint.tone);
  }
}

function defaultPaint(appearance: ThemeAppearance): ThemePaint | null {
  const theme = BUILT_IN_THEMES.find((candidate) => candidate.id === DEFAULT_THEME_ID);
  return theme === undefined ? null : paintTheme(theme.file, appearance);
}

/** Paints the window in the default theme, in the system's light or dark, and follows it. */
export function startTheme(): () => void {
  const query = window.matchMedia(DARK_QUERY);
  const apply = () => {
    const paint = defaultPaint(systemAppearance());
    if (paint !== null) applyPaint(DEFAULT_THEME_ID, paint);
  };
  apply();
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
}
