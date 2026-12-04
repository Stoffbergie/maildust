import "culori/css";

import type { ThemeFile } from "@maildust/contracts";
import { parse } from "culori/fn";

import { BUILT_IN_THEMES } from "./builtInThemes.ts";
import { themeCssLoadsRemoteFiles } from "./themeCss.ts";

const RESERVED_THEME_IDS = new Set(BUILT_IN_THEMES.map((theme) => theme.id));

function colorsOf(file: ThemeFile): ReadonlyArray<string> {
  const seeds = [file.canvas, file.accent].filter((value) => value !== undefined);
  return [
    ...seeds,
    ...Object.values(file.colors ?? {}),
    ...Object.values(file.variants?.light ?? {}),
    ...Object.values(file.variants?.dark ?? {}),
  ];
}

/**
 * Why a theme file from the themes folder or from outside the app can't be used, as the end of a
 * sentence that starts with its name, or null when it can. The same rules T3 Code applies.
 */
export function themeFileProblem(file: ThemeFile): string | null {
  const colors = colorsOf(file);
  if (colors.length === 0) {
    return "has no colours. Give a canvas and an accent, or at least one colour role.";
  }
  const unreadable = colors.find((value) => parse(value) === undefined);
  if (unreadable !== undefined) return `has a colour that can't be read: "${unreadable}".`;
  if (file.css !== undefined && themeCssLoadsRemoteFiles(file.css)) {
    return "has CSS that loads files. Remove @import, image-set(), url() that is not data: or #id, and backslash escapes outside strings.";
  }
  return null;
}

/** Whether an id belongs to a built-in theme, which a theme file can't replace. */
export function isBuiltInThemeId(themeId: string): boolean {
  return RESERVED_THEME_IDS.has(themeId);
}
